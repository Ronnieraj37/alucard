// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";

/// @dev Moves a pool to an exact price.
contract Pusher {
    IPoolManager pm;

    constructor(IPoolManager _pm) {
        pm = _pm;
    }

    receive() external payable {}

    function push(PoolKey calldata k, uint160 to) external {
        pm.unlock(abi.encode(k, to));
    }

    function unlockCallback(bytes calldata d) external returns (bytes memory) {
        (PoolKey memory k, uint160 to) = abi.decode(d, (PoolKey, uint160));
        (uint160 p,,,) = StateLibrary.getSlot0(pm, PoolIdLibrary.toId(k));
        bool down = to < p;
        BalanceDelta r = pm.swap(k, SwapParams(down, -int256(900_000e18), to), "");
        _pay(k.currency0, r.amount0());
        _pay(k.currency1, r.amount1());
        return "";
    }

    function _pay(Currency c, int128 a) internal {
        if (a > 0) {
            pm.take(c, address(this), uint128(a));
        } else if (a < 0) {
            pm.sync(c);
            uint256 x = uint128(-a);
            if (Currency.unwrap(c) == address(0)) {
                pm.settle{value: x}();
            } else {
                c.transfer(address(pm), x);
                pm.settle();
            }
        }
    }
}
