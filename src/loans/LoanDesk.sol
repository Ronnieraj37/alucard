// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {INotifier} from "@uniswap/v4-periphery/src/interfaces/INotifier.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {IPermit2} from "permit2/src/interfaces/IPermit2.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {IAutopilot} from "../interfaces/IAutopilot.sol";
import {IRuleBook} from "../interfaces/IRuleBook.sol";
import {IPrices} from "../interfaces/IPrices.sol";
import {IAlucardCondition} from "../interfaces/IAlucardCondition.sol";
import {IVToken, IVBNB, IVenusComptroller, IVenusOracle} from "../interfaces/external/IVenus.sol";
import {ReentrancyLock} from "../base/ReentrancyLock.sol";

/// @title LoanDesk: one liquidity position and the loan that pays for half of it (testnet work, not audited)
/// @notice An account for one owner. It supplies a dollar stablecoin to Venus (USDT here), borrows BNB (or another
/// token: one template per pair), and puts both into a Uniswap v4 position that runs an ordinary Alucard rule. The Autopilot is unchanged: it pays every exit to the position's owner,
/// which is this desk, and here that money has one use.
///
///  - BNB that arrives repays this desk's debt.
///  - USDT that arrives becomes this desk's collateral.
///
/// So when BNB falls, the position turned into BNB and pays the loan back; when BNB rises, it turned into USDT and backs
/// the loan. Neither needs a swap. Anyone may send money here and anyone may call `settle`: it can only help this loan or
/// go to the owner, which is what a private reserve needs.
///
/// Health is collateral times Venus's liquidation threshold, over the debt. Under 1 (at Venus's own prices, see
/// `venusHealth`) it can be liquidated. The debt is read without the interest since Venus last counted it.
contract LoanDesk is IAlucardCondition, ReentrancyLock {
    using SafeERC20 for IERC20;

    error NotOwner();
    error AlreadyOwned();
    error AlreadyOpen();
    error NothingOpen();
    error BadOpen();
    error BadRule();
    error Unhealthy(uint256 health);
    error Venus(uint256 code);
    error NotPaid();
    error NotOurs();
    error NoPrice();
    error BadAmount();

    event Opened(uint256 indexed id, uint256 collateral, uint256 borrowed);
    event Settled(uint256 repaid, uint256 supplied);
    event SupplyWaits(uint256 amount);
    event CollateralWaits(uint256 shares); // the loan is paid; Venus could not return the collateral yet
    event Closed(uint256 debtLeft);

    struct Open {
        PoolKey key; // the borrowed token and USDT, any pool the RuleBook takes
        uint256 collateral; // USDT to supply
        uint256 lpStable; // USDT for the position
        uint256 borrow; // of the other token, for the position
        int24 tickLower;
        int24 tickUpper;
        uint128 liquidity;
        uint256 minHealth; // refuse to open below this, at Venus's prices
        uint256 deadline;
        uint256 protectBelow; // health (1e18) at which this desk's own condition is true
        IAutopilot.Config config; // the rule; a condition of 0 means this desk's own
    }

    IAutopilot public immutable pilot;
    IPositionManager public immutable posm;
    IRuleBook public immutable book;
    IPrices public immutable prices;
    IPermit2 public immutable permit2;
    IVenusComptroller public immutable comptroller;
    IVToken public immutable vStable;
    IVToken public immutable vDebt;
    IERC20 public immutable stable;
    /// @notice What this desk borrows (0 = native BNB).
    address public immutable borrowed;

    address public owner;
    /// @notice The position (0 = none).
    uint256 public id;
    /// @notice The public level: at or below this health, `isMet` is true.
    uint256 public protectBelow;

    /// @param native whether `vDebt_` is Venus's market for native BNB, which has no `underlying`
    constructor(
        IAutopilot pilot_,
        IPermit2 permit2_,
        IVenusComptroller comptroller_,
        IVToken vStable_,
        IVToken vDebt_,
        bool native
    ) {
        (pilot, posm, book, prices) = (pilot_, pilot_.positionManager(), pilot_.book(), pilot_.prices());
        (permit2, comptroller, vStable, vDebt) = (permit2_, comptroller_, vStable_, vDebt_);
        stable = IERC20(vStable_.underlying());
        borrowed = native ? address(0) : vDebt_.underlying();
        owner = address(this); // the template itself is nobody's
    }

    /// @notice Called once, by the factory, in the transaction that creates the desk.
    function initialize(address owner_) external {
        if (owner != address(0) || owner_ == address(0)) revert AlreadyOwned();
        owner = owner_;
    }

    /// @dev Must stay cheap: the Autopilot sends BNB with 30,000 gas.
    receive() external payable {}

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    // ---------------------------------------------------------------- the owner

    /// @notice Supply, borrow, open the position and attach its rule. Needs an approval of `collateral + lpStable` USDT.
    function open(Open calldata p) external onlyOwner lock returns (uint256 newId) {
        // one loan at a time: what is still owed from an earlier one is closed first
        if (id != 0 || vDebt.borrowBalanceStored(address(this)) != 0) revert AlreadyOpen();
        if (
            block.timestamp > p.deadline || !_isPair(p.key) || p.borrow == 0 || p.collateral == 0
                || p.lpStable > type(uint128).max || p.borrow > type(uint128).max
        ) revert BadOpen();
        // never open into a pool someone pushed away from Chainlink
        book.checkDeposit(p.key, p.config.slippage);

        stable.safeTransferFrom(msg.sender, address(this), p.collateral + p.lpStable);
        _supply(p.collateral);
        address[] memory markets = new address[](1);
        markets[0] = address(vStable);
        _check(comptroller.enterMarkets(markets)[0]);
        _check(vDebt.borrow(p.borrow));

        newId = _mint(p);
        id = newId;
        IERC721(address(posm)).setApprovalForAll(address(pilot), true); // a rule that follows the price mints new ones
        protectBelow = p.protectBelow;
        _settle(); // what the position did not take
        INotifier(address(posm)).subscribe(newId, address(pilot), _rule(p.config));

        // at Venus's prices, which liquidate, and at Chainlink's, which the rule goes by
        uint256 h = venusHealth();
        uint256 own = health();
        if (own < h) h = own;
        if (h < p.minHealth || own <= p.protectBelow) revert Unhealthy(h);
        emit Opened(newId, p.collateral, p.borrow);
    }

    /// @notice Change the rule, or attach one again after the last one ended.
    function setRule(IAutopilot.Config calldata config, uint256 protectBelow_) external onlyOwner lock {
        if (id == 0) revert NothingOpen();
        protectBelow = protectBelow_;
        if (address(INotifier(address(posm)).subscriber(id)) == address(pilot)) pilot.setRule(id, _rule(config));
        else INotifier(address(posm)).subscribe(id, address(pilot), _rule(config));
    }

    /// @notice Take the position out, pay the loan, and send everything left to the owner. When the position alone does not
    /// cover the debt, add `extra` of the borrowed token (BNB: send it along). What is not needed comes back. Works whatever state the Autopilot is in.
    /// @param to who gets it (a contract that refuses BNB can name another address)
    /// @return debtLeft what is still owed: then the collateral stays, and this can be called again
    function close(uint256 min0, uint256 min1, uint256 extra, address to)
        external
        payable
        onlyOwner
        lock
        returns (uint256 debtLeft)
    {
        if (msg.value != (borrowed == address(0) ? extra : 0)) revert BadAmount();
        if (borrowed != address(0) && extra > 0) IERC20(borrowed).safeTransferFrom(msg.sender, address(this), extra);
        // a position that is gone (its rule followed the price) is only forgotten: `follow` or `takePosition` has the new one
        if (_ownerOf(id) == address(this)) {
            // first unsubscribe (Uniswap caps the gas and ignores a revert), so that burning asks nobody
            if (address(INotifier(address(posm)).subscriber(id)) != address(0)) {
                INotifier(address(posm)).unsubscribe(id);
            }
            bytes[] memory a = new bytes[](2);
            (PoolKey memory key,) = posm.getPoolAndPositionInfo(id);
            a[0] = abi.encode(id, min0, min1, bytes(""));
            a[1] = abi.encode(key.currency0, key.currency1, address(this));
            _modify(abi.encodePacked(uint8(Actions.BURN_POSITION), uint8(Actions.TAKE_PAIR)), a, 0);
        }
        id = 0;
        _collectOwed();
        _repay();
        debtLeft = vDebt.borrowBalanceCurrent(address(this));
        if (debtLeft == 0) {
            uint256 shares = vStable.balanceOf(address(this));
            // paid back stays paid back, also when Venus cannot hand the collateral out now: call this again for it
            if (shares > 0 && !_tryRedeem(shares)) emit CollateralWaits(shares);
            _payOut(to);
        } else {
            _trySupply();
        }
        emit Closed(debtLeft);
    }

    /// @notice Take collateral back. Venus refuses what the loan needs.
    function withdrawCollateral(uint256 amount, address to) external onlyOwner lock {
        _check(vStable.redeemUnderlying(amount));
        stable.safeTransfer(to, stable.balanceOf(address(this)));
    }

    /// @notice Take idle money out. While there is a debt, anyone could have settled it instead.
    function sweep(address to) external onlyOwner lock {
        _collectOwed();
        _payOut(to);
    }

    /// @notice Take any Uniswap position of this desk, as it is. Transferring ends its rule.
    function takePosition(uint256 which, address to) external onlyOwner lock {
        if (which == id) id = 0;
        IERC721(address(posm)).transferFrom(address(this), to, which);
    }

    // ---------------------------------------------------------------- anyone

    /// @notice Run a side of the rule that is due, and use what it paid for the loan, in one transaction.
    /// @param payTo who gets the Autopilot's gas payment
    function protect(bool upper, address payTo) external lock {
        uint256 old = id;
        if (old == 0) revert NothingOpen();
        uint256 next = posm.nextTokenId();
        pilot.run(old, upper, payTo);
        // the rule followed the price into a new position, and burned this one
        if (_ownerOf(old) != address(this) && _isOurs(next)) id = next;
        _settle();
    }

    /// @notice Use the money lying here for the loan.
    function settle() external lock returns (uint256 repaid, uint256 supplied) {
        return _settle();
    }

    /// @notice After someone ran a rule that follows the price at the Autopilot directly: note the new position. The owner
    /// can also note one without a rule (its last run ended it).
    function follow(uint256 newId) external lock {
        bool ours = msg.sender == owner ? _ownerOf(newId) == address(this) : _isOurs(newId);
        if (_ownerOf(id) == address(this) || !ours) revert NotOurs();
        id = newId;
    }

    // ---------------------------------------------------------------- views

    /// @notice Collateral that counts, debt (USD, 8 decimals) and health (18 decimals, max without a debt), at Chainlink's
    /// prices from Alucard's own list. Reverts without a fresh price; a rule could not run then either.
    /// @dev Not Venus's own oracle: that one alone would use up the 200,000 gas a condition gets.
    function account() public view returns (uint256 backing, uint256 debt, uint256 health_) {
        bool ok;
        uint256 owes = vDebt.borrowBalanceStored(address(this));
        if (owes == 0) return (_backing(), 0, type(uint256).max);
        (ok, debt) = prices.usd(borrowed, owes);
        if (!ok || debt == 0) revert NoPrice();
        backing = _backing();
        health_ = backing * 1e18 / debt;
    }

    function health() public view returns (uint256 h) {
        (,, h) = account();
    }

    function _backing() internal view returns (uint256 value) {
        bool ok;
        (,,, uint256 threshold,,,) = comptroller.markets(address(vStable));
        (ok, value) = prices.usd(
            address(stable), vStable.balanceOf(address(this)) * vStable.exchangeRateStored() / 1e18 * threshold / 1e18
        );
        if (!ok) revert NoPrice();
    }

    /// @notice The health at Venus's own prices: what it liquidates by.
    function venusHealth() public view returns (uint256) {
        IVenusOracle oracle = IVenusOracle(comptroller.oracle());
        uint256 owes = vDebt.borrowBalanceStored(address(this));
        if (owes == 0) return type(uint256).max;
        uint256 debt = owes * oracle.getUnderlyingPrice(address(vDebt)) / 1e18;
        if (debt == 0) revert NoPrice();
        (,,, uint256 threshold,,,) = comptroller.markets(address(vStable));
        return vStable.balanceOf(address(this)) * vStable.exchangeRateStored() / 1e18
            * oracle.getUnderlyingPrice(address(vStable)) / 1e18 * threshold / debt;
    }

    /// @inheritdoc IAlucardCondition
    /// @dev This desk's own, public condition. For a level nobody can read, a rule names `SealedHealth` instead.
    function isMet(address, uint256, bool) external view returns (bool) {
        return health() <= protectBelow;
    }

    // ---------------------------------------------------------------- inside

    function _rule(IAutopilot.Config calldata config) internal view returns (bytes memory) {
        IAutopilot.Config memory c = config;
        // a second leg would keep money outside the desk, where it cannot help the loan
        if (c.legs != 0) revert BadRule();
        if (c.condition == address(0)) c.condition = address(this);
        return abi.encode(c);
    }

    function _mint(Open calldata p) internal returns (uint256 newId) {
        _allow(address(stable), p.lpStable);
        if (borrowed != address(0)) _allow(borrowed, p.borrow);
        bool first = Currency.unwrap(p.key.currency0) == borrowed;
        newId = posm.nextTokenId();
        bytes[] memory a = new bytes[](3);
        a[0] = abi.encode(
            p.key,
            p.tickLower,
            p.tickUpper,
            uint256(p.liquidity),
            uint128(first ? p.borrow : p.lpStable),
            uint128(first ? p.lpStable : p.borrow),
            address(this),
            bytes("")
        );
        a[1] = abi.encode(p.key.currency0, p.key.currency1);
        a[2] = abi.encode(p.key.currency0, address(this));
        _modify(
            abi.encodePacked(uint8(Actions.MINT_POSITION), uint8(Actions.SETTLE_PAIR), uint8(Actions.SWEEP)),
            a,
            borrowed == address(0) ? p.borrow : 0
        );
        _allow(address(stable), 0);
        if (borrowed != address(0)) _allow(borrowed, 0);
    }

    /// @dev Let Uniswap's PositionManager take up to this much, in this block.
    function _allow(address token, uint256 amount) internal {
        IERC20(token).forceApprove(address(permit2), amount);
        permit2.approve(token, address(posm), uint160(amount), uint48(block.timestamp));
    }

    function _isPair(PoolKey calldata key) internal view returns (bool) {
        (address a, address b) = (Currency.unwrap(key.currency0), Currency.unwrap(key.currency1));
        return (a == borrowed && b == address(stable)) || (a == address(stable) && b == borrowed);
    }

    function _modify(bytes memory actions, bytes[] memory args, uint256 value) internal {
        posm.modifyLiquidities{value: value}(abi.encode(actions, args), block.timestamp);
    }

    function _settle() internal returns (uint256 repaid, uint256 supplied) {
        _collectOwed();
        repaid = _repay();
        supplied = _trySupply();
        emit Settled(repaid, supplied);
    }

    /// @dev Payouts the Autopilot could not deliver wait there. Never in the way of leaving.
    function _collectOwed() internal {
        if (address(pilot).code.length == 0) return;
        _collect(Currency.wrap(borrowed));
        _collect(Currency.wrap(address(stable)));
    }

    function _collect(Currency c) internal {
        try pilot.owed(address(this), c) returns (uint256 due) {
            if (due > 0) try pilot.withdraw(c, address(this)) {} catch {}
        } catch {}
    }

    function _repay() internal returns (uint256 amount) {
        uint256 debt = vDebt.borrowBalanceCurrent(address(this)); // with the interest up to now
        uint256 have = Currency.wrap(borrowed).balanceOfSelf();
        amount = have < debt ? have : debt;
        if (amount == 0) return 0;
        if (borrowed == address(0)) {
            IVBNB(address(vDebt)).repayBorrow{value: amount}();
        } else {
            IERC20(borrowed).forceApprove(address(vDebt), amount);
            _check(vDebt.repayBorrow(amount));
        }
    }

    function _supply(uint256 amount) internal {
        if (amount == 0) return;
        stable.forceApprove(address(vStable), amount);
        _check(vStable.mint(amount));
    }

    /// @dev When Venus takes no USDT now (a pause, a full cap), it waits here for the next `settle`: what repaid the loan
    /// must not be undone for it.
    function _trySupply() internal returns (uint256 amount) {
        amount = stable.balanceOf(address(this));
        if (amount == 0) return 0;
        stable.forceApprove(address(vStable), amount);
        try vStable.mint(amount) returns (uint256 code) {
            if (code == 0) return amount;
        } catch {}
        stable.forceApprove(address(vStable), 0);
        emit SupplyWaits(amount);
        return 0;
    }

    function _tryRedeem(uint256 shares) internal returns (bool) {
        try vStable.redeem(shares) returns (uint256 code) {
            return code == 0;
        } catch {
            return false;
        }
    }

    function _payOut(address to) internal {
        uint256 u = stable.balanceOf(address(this));
        if (u > 0) stable.safeTransfer(to, u);
        if (borrowed != address(0)) {
            uint256 t = IERC20(borrowed).balanceOf(address(this));
            if (t > 0) IERC20(borrowed).safeTransfer(to, t);
        }
        uint256 b = address(this).balance;
        if (b > 0) {
            (bool ok,) = to.call{value: b}("");
            if (!ok) revert NotPaid();
        }
    }

    function _check(uint256 code) internal pure {
        if (code != 0) revert Venus(code);
    }

    /// @dev A position of this desk that carries its rule.
    function _isOurs(uint256 which) internal view returns (bool) {
        return _ownerOf(which) == address(this) && pilot.ruleOf(which).owner == address(this);
    }

    function _ownerOf(uint256 which) internal view returns (address) {
        try IERC721(address(posm)).ownerOf(which) returns (address o) {
            return o;
        } catch {
            return address(0);
        }
    }
}
