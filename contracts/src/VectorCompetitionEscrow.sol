// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface ICompetitionToken {
    function balanceOf(address owner) external view returns (uint256);
    function transfer(address receiver, uint256 amount) external returns (bool);
    function transferFrom(address owner, address receiver, uint256 amount) external returns (bool);
}

/// @notice Competition escrow generation 3 (policy set vector-mvp-provisional@3; local Anvil and Base Sepolia only).
/// @dev Timeline after the challenge window closes (challengeEnd), half-open intervals, no gaps and no overlaps:
///   authorization period [challengeEnd, +2 days) and recovery period [+2 days, +5 days): reviewers may authorize;
///   from +5 days (the terminal deadline): only the authorization-timeout refund to the sponsor.
/// Authority is fixed at funding by the committed lane:
///   Objective: either appointed reviewer, at any time before the terminal deadline. The off-chain outcome is
///     mechanically determined, but this contract cannot check that: it trusts both reviewers equally.
///   Judgment: exactly one reviewer at any instant: primary [0, 1 day), backup [1, 2 days), then in recovery
///     primary [2 days, 3.5 days), backup [3.5 days, 5 days). A signature becomes executable again in its signer's
///     recovery turn, so an authorization issued near a turn's end is not lost.
/// Outcomes a reviewer can authorize: pay the named recipient, refund the sponsor because no submission was eligible, or
/// refund the sponsor because verification stayed unresolved. Vector holds no key; anyone may submit a signed outcome.
/// The contract does not verify eligibility, verification or selection: those are off-chain judgments by the reviewers.
contract VectorCompetitionEscrow {
    /// TimeoutRefunded: no valid authorization was executed before the terminal deadline. It makes no eligibility ruling.
    /// UnresolvedRefunded: a reviewer authorized a refund because verification that could change the outcome stayed unresolved.
    enum Status { None, Funded, Paid, Refunded, TimeoutRefunded, UnresolvedRefunded }
    enum Lane { None, Objective, Judgment }

    struct Escrow {
        address sponsor;
        bytes32 manifest;
        uint128 reward;
        address primary;
        address backup;
        uint64 submissionEnd;
        uint64 challengeEnd;
        Lane lane;
        Status status;
    }

    struct Resolution {
        bytes32 escrowId;
        bytes32 resolutionHash;
        bytes32 artifactHash;
        address recipient;
        uint8 outcome;
    }

    error InvalidEscrow();
    error InvalidResolution();
    error IncorrectTransfer();
    error WrongNetwork();
    event Funded(bytes32 indexed escrowId, address indexed sponsor, bytes32 indexed manifest, uint128 reward);
    event Settled(bytes32 indexed escrowId, Status status, address recipient, bytes32 resolutionHash, bytes32 artifactHash);

    string public constant VERSION = "vector-competition-escrow/3";
    uint64 public constant STAGE_LENGTH = 1 days;
    uint64 public constant AUTHORIZATION_LENGTH = 2 days;
    uint64 public constant RECOVERY_TURN = 36 hours;
    uint64 public constant TERMINAL_DELAY = 5 days;
    bytes32 private constant DOMAIN = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant RESOLUTION = keccak256("Resolution(bytes32 escrowId,bytes32 resolutionHash,bytes32 artifactHash,address recipient,uint8 outcome)");
    uint256 private constant HALF_ORDER = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;
    ICompetitionToken public immutable token;
    mapping(bytes32 => Escrow) private escrows;
    bool private entered;

    constructor(address asset) {
        if (block.chainid != 31337 && block.chainid != 84532) revert WrongNetwork();
        if (asset.code.length == 0) revert InvalidEscrow();
        token = ICompetitionToken(asset);
    }

    modifier nonReentrant() {
        if (entered) revert InvalidEscrow();
        entered = true;
        _;
        entered = false;
    }

    function fund(bytes32 manifest, uint128 reward, address primary, address backup, uint64 submissionEnd,
        uint64 reviewSeconds, uint64 challengeSeconds, Lane lane) external nonReentrant returns (bytes32 id) {
        id = keccak256(abi.encode(msg.sender, manifest));
        if (escrows[id].status != Status.None || manifest == bytes32(0) || reward == 0 || submissionEnd <= block.timestamp
            || primary == address(0) || backup == address(0) || primary == backup || primary == msg.sender || backup == msg.sender
            || reviewSeconds < 1 hours || reviewSeconds > 30 days || challengeSeconds < 1 hours || challengeSeconds > 30 days
            || lane == Lane.None) {
            revert InvalidEscrow();
        }
        uint64 challengeEnd = submissionEnd + reviewSeconds + challengeSeconds;
        if (challengeEnd > type(uint64).max - TERMINAL_DELAY) revert InvalidEscrow();
        escrows[id] = Escrow(msg.sender, manifest, reward, primary, backup, submissionEnd, challengeEnd, lane, Status.Funded);
        uint256 escrowBalance = token.balanceOf(address(this));
        uint256 sponsorBalance = token.balanceOf(msg.sender);
        if (!token.transferFrom(msg.sender, address(this), reward) || token.balanceOf(address(this)) != escrowBalance + reward
            || sponsorBalance != token.balanceOf(msg.sender) + reward) revert IncorrectTransfer();
        emit Funded(id, msg.sender, manifest, reward);
    }

    function getEscrow(bytes32 id) external view returns (Escrow memory) { return escrows[id]; }

    function resolutionDigest(Resolution calldata decision) public view returns (bytes32) {
        bytes32 domain = keccak256(abi.encode(DOMAIN, keccak256("Vector Competition"), keccak256("3"), block.chainid, address(this)));
        bytes32 commitment = keccak256(abi.encode(RESOLUTION, decision.escrowId, decision.resolutionHash,
            decision.artifactHash, decision.recipient, decision.outcome));
        return keccak256(abi.encodePacked("\x19\x01", domain, commitment));
    }

    /// @notice Whether `signer` may authorize a settlement of escrow `id` at time `at` (zero address for none).
    function authorityAt(bytes32 id, uint64 at) public view returns (address only, bool eitherReviewer) {
        Escrow storage agreement = escrows[id];
        if (agreement.status != Status.Funded || at < agreement.challengeEnd || at >= agreement.challengeEnd + TERMINAL_DELAY) {
            return (address(0), false);
        }
        if (agreement.lane == Lane.Objective) return (address(0), true);
        uint64 offset = at - agreement.challengeEnd;
        bool primaryTurn = offset < STAGE_LENGTH || (offset >= AUTHORIZATION_LENGTH && offset < AUTHORIZATION_LENGTH + RECOVERY_TURN);
        return (primaryTurn ? agreement.primary : agreement.backup, false);
    }

    function settle(Resolution calldata decision, uint8 v, bytes32 r, bytes32 s) external nonReentrant {
        Escrow storage agreement = escrows[decision.escrowId];
        if (decision.resolutionHash == bytes32(0) || (v != 27 && v != 28) || uint256(s) > HALF_ORDER) revert InvalidResolution();
        (address only, bool either) = authorityAt(decision.escrowId, uint64(block.timestamp));
        address signer = ecrecover(resolutionDigest(decision), v, r, s);
        if (signer == address(0) || !(either ? signer == agreement.primary || signer == agreement.backup : signer == only)) revert InvalidResolution();
        Status outcome;
        if (decision.outcome == 1 && decision.recipient != address(0) && decision.recipient != address(this)
            && decision.recipient != agreement.sponsor && decision.recipient != agreement.primary
            && decision.recipient != agreement.backup && decision.artifactHash != bytes32(0)) {
            outcome = Status.Paid;
        } else if ((decision.outcome == 2 || decision.outcome == 3) && decision.recipient == agreement.sponsor && decision.artifactHash == bytes32(0)) {
            outcome = decision.outcome == 2 ? Status.Refunded : Status.UnresolvedRefunded;
        } else {
            revert InvalidResolution();
        }
        deliver(agreement, outcome, decision.recipient);
        emit Settled(decision.escrowId, outcome, decision.recipient, decision.resolutionHash, decision.artifactHash);
    }

    /// @notice Authorization-timeout refund. Available to anyone from the terminal deadline when nothing was settled.
    /// The reward can only go to the sponsor, and only once.
    function refundAfterAuthorizationTimeout(bytes32 id) external nonReentrant {
        Escrow storage agreement = escrows[id];
        if (agreement.status != Status.Funded || block.timestamp < agreement.challengeEnd + TERMINAL_DELAY) revert InvalidResolution();
        deliver(agreement, Status.TimeoutRefunded, agreement.sponsor);
        emit Settled(id, Status.TimeoutRefunded, agreement.sponsor, bytes32(0), bytes32(0));
    }

    function deliver(Escrow storage agreement, Status outcome, address recipient) private {
        agreement.status = outcome;
        uint256 escrowBalance = token.balanceOf(address(this));
        uint256 recipientBalance = token.balanceOf(recipient);
        if (!token.transfer(recipient, agreement.reward) || token.balanceOf(recipient) != recipientBalance + agreement.reward
            || escrowBalance != token.balanceOf(address(this)) + agreement.reward) revert IncorrectTransfer();
    }
}
