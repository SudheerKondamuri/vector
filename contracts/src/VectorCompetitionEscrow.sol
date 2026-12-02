// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface ICompetitionToken {
    function balanceOf(address owner) external view returns (uint256);
    function transfer(address receiver, uint256 amount) external returns (bool);
    function transferFrom(address owner, address receiver, uint256 amount) external returns (bool);
}

/// @notice Local-chain fixture for the proposed competitive settlement policy.
/// @dev Reviewers authorize off-chain judgments. The contract does not verify the eligibility computation.
contract VectorCompetitionEscrow {
    enum Status { None, Funded, Paid, Refunded, Unresolved }

    struct Escrow {
        address sponsor;
        bytes32 manifest;
        uint128 reward;
        address primary;
        address backup;
        uint64 submissionEnd;
        uint64 challengeEnd;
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

    uint64 public constant STAGE_LENGTH = 1 days;
    uint64 public constant RECOVERY_GRACE = 30 days;
    bytes32 private constant DOMAIN = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant RESOLUTION = keccak256("Resolution(bytes32 escrowId,bytes32 resolutionHash,bytes32 artifactHash,address recipient,uint8 outcome)");
    uint256 private constant HALF_ORDER = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;
    ICompetitionToken public immutable token;
    mapping(bytes32 => Escrow) private escrows;
    bool private entered;

    constructor(address asset) {
        if (block.chainid != 31337) revert WrongNetwork();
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
        uint64 reviewSeconds, uint64 challengeSeconds) external nonReentrant returns (bytes32 id) {
        id = keccak256(abi.encode(msg.sender, manifest));
        if (escrows[id].status != Status.None || manifest == bytes32(0) || reward == 0 || submissionEnd <= block.timestamp
            || primary == address(0) || backup == address(0) || primary == backup || primary == msg.sender || backup == msg.sender
            || reviewSeconds < 1 hours || reviewSeconds > 30 days || challengeSeconds < 1 hours || challengeSeconds > 30 days) {
            revert InvalidEscrow();
        }
        uint64 challengeEnd = submissionEnd + reviewSeconds + challengeSeconds;
        // Ensure all derived execution deadlines fit their representation.
        if (challengeEnd > type(uint64).max - 2 * STAGE_LENGTH - RECOVERY_GRACE) revert InvalidEscrow();
        escrows[id] = Escrow(msg.sender, manifest, reward, primary, backup, submissionEnd, challengeEnd, Status.Funded);
        uint256 escrowBalance = token.balanceOf(address(this));
        uint256 sponsorBalance = token.balanceOf(msg.sender);
        if (!token.transferFrom(msg.sender, address(this), reward) || token.balanceOf(address(this)) != escrowBalance + reward
            || sponsorBalance != token.balanceOf(msg.sender) + reward) revert IncorrectTransfer();
        emit Funded(id, msg.sender, manifest, reward);
    }

    function getEscrow(bytes32 id) external view returns (Escrow memory) { return escrows[id]; }

    function resolutionDigest(Resolution calldata decision) public view returns (bytes32) {
        bytes32 domain = keccak256(abi.encode(DOMAIN, keccak256("Vector Competition"), keccak256("1"), block.chainid, address(this)));
        bytes32 commitment = keccak256(abi.encode(RESOLUTION, decision.escrowId, decision.resolutionHash,
            decision.artifactHash, decision.recipient, decision.outcome));
        return keccak256(abi.encodePacked("\x19\x01", domain, commitment));
    }

    function settle(Resolution calldata decision, uint8 v, bytes32 r, bytes32 s) external nonReentrant {
        Escrow storage agreement = escrows[decision.escrowId];
        if (agreement.status != Status.Funded || block.timestamp < agreement.challengeEnd
            || block.timestamp >= agreement.challengeEnd + 2 * STAGE_LENGTH || decision.resolutionHash == bytes32(0)
            || (v != 27 && v != 28) || uint256(s) > HALF_ORDER) revert InvalidResolution();
        address authority = block.timestamp < agreement.challengeEnd + STAGE_LENGTH ? agreement.primary : agreement.backup;
        if (ecrecover(resolutionDigest(decision), v, r, s) != authority) revert InvalidResolution();
        Status outcome;
        if (decision.outcome == 1 && decision.recipient != address(0) && decision.recipient != address(this)
            && decision.recipient != agreement.sponsor && decision.recipient != agreement.primary
            && decision.recipient != agreement.backup && decision.artifactHash != bytes32(0)) {
            outcome = Status.Paid;
        } else if (decision.outcome == 2 && decision.recipient == agreement.sponsor && decision.artifactHash == bytes32(0)) {
            outcome = Status.Refunded;
        } else {
            revert InvalidResolution();
        }
        deliver(agreement, outcome, decision.recipient);
        emit Settled(decision.escrowId, outcome, decision.recipient, decision.resolutionHash, decision.artifactHash);
    }

    /// @notice Test-only liveness escape. The unresolved outcome gives no ruling on eligibility.
    function recoverUnresolved(bytes32 id) external nonReentrant {
        Escrow storage agreement = escrows[id];
        if (agreement.status != Status.Funded || block.timestamp < agreement.challengeEnd + 2 * STAGE_LENGTH + RECOVERY_GRACE) {
            revert InvalidResolution();
        }
        deliver(agreement, Status.Unresolved, agreement.sponsor);
        emit Settled(id, Status.Unresolved, agreement.sponsor, bytes32(0), bytes32(0));
    }

    function deliver(Escrow storage agreement, Status outcome, address recipient) private {
        agreement.status = outcome;
        uint256 escrowBalance = token.balanceOf(address(this));
        uint256 recipientBalance = token.balanceOf(recipient);
        if (!token.transfer(recipient, agreement.reward) || token.balanceOf(recipient) != recipientBalance + agreement.reward
            || escrowBalance != token.balanceOf(address(this)) + agreement.reward) revert IncorrectTransfer();
    }
}
