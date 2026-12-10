// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {VectorCompetitionEscrow} from "../legacy/VectorCompetitionEscrowV2.sol";
import {CompetitionTestToken} from "./VectorCompetitionEscrowV2.t.sol";

interface VmLifecycle {
    function addr(uint256 key) external returns (address);
    function sign(uint256 key, bytes32 digest) external returns (uint8, bytes32, bytes32);
    function warp(uint256 timestamp) external;
}

/// Drives escrows through funding, time, reviewer settlement and the reviewer-timeout refund in arbitrary order.
/// Every action that the contract accepts is recorded, so the invariants below can check it.
contract CompetitionLifecycleHandler {
    VmLifecycle private constant vm = VmLifecycle(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant PRIMARY_KEY = 11;
    uint256 private constant BACKUP_KEY = 12;
    VectorCompetitionEscrow public immutable escrow;
    CompetitionTestToken public immutable token;
    address public immutable winner;
    bytes32[] public ids;
    mapping(bytes32 => uint8) public recorded;
    mapping(bytes32 => uint64) public challengeEnds;
    uint256 public minted;
    uint256 public accepted;
    bool public violation;

    constructor(VectorCompetitionEscrow escrow_, CompetitionTestToken token_) {
        escrow = escrow_;
        token = token_;
        winner = vm.addr(13);
    }

    function count() external view returns (uint256) { return ids.length; }

    function fund(uint64 reward) external {
        reward = 1 + reward % 1_000_000;
        token.mint(address(this), reward);
        minted += reward;
        token.approve(address(escrow), reward);
        bytes32 id = escrow.fund(keccak256(abi.encode(ids.length)), reward, vm.addr(PRIMARY_KEY), vm.addr(BACKUP_KEY),
            uint64(block.timestamp + 1 hours), 1 hours, 1 hours);
        ids.push(id);
        recorded[id] = 1;
        challengeEnds[id] = uint64(block.timestamp + 3 hours);
        accepted++;
    }

    function advance(uint32 seconds_) external {
        vm.warp(block.timestamp + 1 hours + seconds_ % 30 hours);
    }

    /// Signs with the reviewer whose stage is active, or deliberately with the other one.
    function settle(uint256 index, bool pay, bool wrongSigner) external {
        if (ids.length == 0) return;
        bytes32 id = ids[index % ids.length];
        bool backupSigns = (block.timestamp >= challengeEnds[id] + 1 days) != wrongSigner;
        VectorCompetitionEscrow.Resolution memory decision = pay
            ? VectorCompetitionEscrow.Resolution(id, keccak256("resolution"), keccak256("artifact"), winner, 1)
            : VectorCompetitionEscrow.Resolution(id, keccak256("resolution"), bytes32(0), address(this), 2);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(backupSigns ? BACKUP_KEY : PRIMARY_KEY, escrow.resolutionDigest(decision));
        try escrow.settle(decision, v, r, s) {
            uint64 end = challengeEnds[id];
            bool inPrimary = block.timestamp >= end && block.timestamp < end + 1 days;
            bool inBackup = block.timestamp >= end + 1 days && block.timestamp < end + 2 days;
            // Accepted only from Funded, and only from the reviewer whose stage is active.
            if (recorded[id] != 1 || !(backupSigns ? inBackup : inPrimary)) violation = true;
            recorded[id] = pay ? 2 : 3;
            accepted++;
        } catch {}
    }

    function timeout(uint256 index) external {
        if (ids.length == 0) return;
        bytes32 id = ids[index % ids.length];
        try escrow.refundAfterReviewerTimeout(id) {
            // Accepted only from Funded, and only once both reviewer stages have ended.
            if (recorded[id] != 1 || block.timestamp < challengeEnds[id] + 2 days) violation = true;
            recorded[id] = 4;
            accepted++;
        } catch {}
    }
}

contract VectorCompetitionEscrowLifecycleTest {
    VectorCompetitionEscrow private escrow;
    CompetitionTestToken private token;
    CompetitionLifecycleHandler private handler;

    function setUp() public {
        token = new CompetitionTestToken();
        escrow = new VectorCompetitionEscrow(address(token));
        handler = new CompetitionLifecycleHandler(escrow, token);
    }

    /// A fixed sequence through the same handler: payment by the primary, a refused wrong signer, a backup refund,
    /// a refused early timeout and a timeout refund. The invariants must hold after every step.
    function testHandlerReachesEveryTerminalOutcome() public {
        handler.fund(10);
        handler.fund(20);
        handler.fund(30);
        handler.advance(2 hours); // into the primary stage of all three (challenge ends 3 hours after funding)
        handler.settle(0, true, true); // wrong signer: refused
        require(handler.recorded(handler.ids(0)) == 1);
        handler.settle(0, true, false); // primary pays the winner
        handler.timeout(1); // too early: refused
        handler.advance(23 hours); // backup stage
        handler.settle(1, false, false); // backup refunds the sponsor
        handler.advance(23 hours); // both stages over
        handler.settle(2, true, false); // nobody has authority any more
        handler.timeout(2);
        require(handler.recorded(handler.ids(0)) == 2 && handler.recorded(handler.ids(1)) == 3 && handler.recorded(handler.ids(2)) == 4);
        invariantFundsConservedAndOnlyFundedEscrowsHoldBalance();
        invariantStatusMatchesAcceptedActionsAndAuthority();
    }

    function targetContracts() public view returns (address[] memory targets) {
        targets = new address[](1);
        targets[0] = address(handler);
    }

    /// The escrow holds exactly the rewards of escrows that are still funded, and no tokens appear or vanish.
    function invariantFundsConservedAndOnlyFundedEscrowsHoldBalance() public view {
        uint256 locked;
        for (uint256 index = 0; index < handler.count(); index++) {
            VectorCompetitionEscrow.Escrow memory record = escrow.getEscrow(handler.ids(index));
            if (record.status == VectorCompetitionEscrow.Status.Funded) locked += record.reward;
        }
        require(token.balanceOf(address(escrow)) == locked, "escrow balance differs from funded rewards");
        require(token.balanceOf(address(escrow)) + token.balanceOf(address(handler)) + token.balanceOf(handler.winner()) == handler.minted(),
            "tokens were created or lost");
    }

    /// On-chain status always equals the status implied by the accepted actions, so terminal states never change.
    function invariantStatusMatchesAcceptedActionsAndAuthority() public view {
        require(!handler.violation(), "an action was accepted outside its authority window or after settlement");
        for (uint256 index = 0; index < handler.count(); index++) {
            bytes32 id = handler.ids(index);
            require(uint8(escrow.getEscrow(id).status) == handler.recorded(id), "status diverged from accepted actions");
        }
    }
}
