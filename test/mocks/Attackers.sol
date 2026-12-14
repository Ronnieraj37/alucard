// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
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

