// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {INotifier} from "@uniswap/v4-periphery/src/interfaces/INotifier.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";

import {IAutopilot} from "../../src/interfaces/IAutopilot.sol";

/// @notice Opens its own unlock, leaves a debt at the PositionManager (TAKE), then runs a group inside it, hoping the
/// members' money pays the debt.
contract Thief {
    IPoolManager pm;
    IPositionManager posm;
    IAutopilot pilot;

    constructor(IPoolManager _pm, IPositionManager _posm, IAutopilot _pilot) {
        (pm, posm, pilot) = (_pm, _posm, _pilot);
    }

    function steal(uint256[] calldata ids, Currency c, uint256 amount) external {
        pm.unlock(abi.encode(ids, c, amount));
    }

    function unlockCallback(bytes calldata d) external returns (bytes memory) {
        (uint256[] memory ids, Currency c, uint256 amount) = abi.decode(d, (uint256[], Currency, uint256));
        if (amount > 0) {
            bytes[] memory p = new bytes[](1);
            p[0] = abi.encode(c, address(this), amount);
            posm.modifyLiquiditiesWithoutUnlock(abi.encodePacked(uint8(Actions.TAKE)), p);
        }
        pilot.runTogether(ids, false, address(this));
        return "";
    }

    receive() external payable {}
}

/// @notice Receives a gas payment and tries to leave a debt at the PositionManager from inside the run.
contract Payee {
    IPositionManager posm;
    uint256 amount;
    bool public took;
    bool busy;

    constructor(IPositionManager _posm, uint256 _amount) {
        (posm, amount) = (_posm, _amount);
    }

    receive() external payable {
        if (took || busy) return;
        busy = true;
        bytes[] memory p = new bytes[](1);
        p[0] = abi.encode(Currency.wrap(address(0)), address(this), amount);
        try posm.modifyLiquiditiesWithoutUnlock(abi.encodePacked(uint8(Actions.TAKE)), p) {
            took = true;
        } catch {}
        busy = false;
    }
}

interface ITokenReceiver {
    function onToken() external;
}

/// @notice A token that calls whoever receives it, as ERC-777-style tokens do: unlike an ETH payout (PAYOUT_GAS), the
/// receiver runs with all the gas left.
contract CallbackToken is MockERC20 {
    constructor() MockERC20("Callback", "CB", 18) {}

    function transfer(address to, uint256 amount) public override returns (bool) {
        bool ok = super.transfer(to, amount);
        if (to.code.length > 0) {
            try ITokenReceiver(to).onToken() {} catch {}
        }
        return ok;
    }
}

/// @notice Paid in a CallbackToken, leaves a debt at the PositionManager from inside the run (it takes `c` it was
/// never given), hoping the next member's money pays it.
contract TokenPayee is ITokenReceiver {
    IPositionManager posm;
    Currency c;
    uint256 amount;
    bool public took;

    constructor(IPositionManager _posm, Currency _c, uint256 _amount) {
        (posm, c, amount) = (_posm, _c, _amount);
    }

    function onToken() external {
        if (took) return;
        took = true;
        bytes[] memory p = new bytes[](1);
        p[0] = abi.encode(c, address(this), amount);
        posm.modifyLiquiditiesWithoutUnlock(abi.encodePacked(uint8(Actions.TAKE)), p);
    }
}


/// @notice Owns a position. Paid in ETH, it leaves a credit of 1 wei open at the PoolManager, which undoes the whole unlock.
contract SettlingOwner {
    IPoolManager immutable pm;
    IAutopilot immutable pilot;

    constructor(IPoolManager _pm, IAutopilot _pilot) {
        (pm, pilot) = (_pm, _pilot);
    }

    receive() external payable {
        if (msg.sender == address(pilot)) pm.settle{value: 1}();
    }
}

/// @notice Attaches a rule to its position, then burns the position while it is paid.
contract BurningOwner {
    IPositionManager immutable posm;
    IAutopilot immutable pilot;
    uint256 id;
    PoolKey key;
    bool armed;

    constructor(IPositionManager _posm, IAutopilot _pilot) {
        (posm, pilot) = (_posm, _pilot);
    }

    function go(uint256 _id, PoolKey memory k, bytes memory rule) external {
        (id, key) = (_id, k);
        IERC721(address(posm)).approve(address(pilot), id);
        INotifier(address(posm)).subscribe(id, address(pilot), rule);
        armed = true;
        pilot.withdraw(Currency.wrap(address(0)), address(this));
    }

    receive() external payable {
        if (!armed) return;
        armed = false;
        bytes[] memory p = new bytes[](2);
        p[0] = abi.encode(id, uint128(0), uint128(0), bytes(""));
        p[1] = abi.encode(key.currency0, key.currency1, address(this));
        bytes memory actions = abi.encodePacked(uint8(Actions.BURN_POSITION), uint8(Actions.TAKE_PAIR));
        posm.modifyLiquidities(abi.encode(actions, p), block.timestamp);
    }
}

/// @notice A subscriber that pushes the pool's price the next time its position changes.
contract PushingSubscriber {
    IPoolManager immutable pm;
    PoolKey key;
    int24 to;
    bool armed;

    constructor(IPoolManager _pm, PoolKey memory k) {
        (pm, key) = (_pm, k);
    }

    function arm(int24 tick) external {
        (to, armed) = (tick, true);
    }

    function notifySubscribe(uint256, bytes calldata) external {}
    function notifyUnsubscribe(uint256) external {}

    function notifyModifyLiquidity(uint256, int256, int256) external {
        if (!armed) return;
        armed = false;
        BalanceDelta d = pm.swap(key, SwapParams(true, -int256(1e25), TickMath.getSqrtPriceAtTick(to)), "");
        pm.sync(key.currency0);
        key.currency0.transfer(address(pm), uint128(-d.amount0()));
        pm.settle();
        pm.take(key.currency1, address(this), uint128(d.amount1()));
    }
}
