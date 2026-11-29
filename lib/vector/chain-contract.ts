import type { Address, Hex } from "viem";

/** Generated from VectorPolicyEscrow.sol; rerun npm run chain:deploy after contract changes. */
export const vectorPolicyEscrowAbi = [
  {
    "inputs": [],
    "name": "InvalidContext",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "InvalidSignature",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "InvalidState",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "InvalidTerms",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "InvalidTime",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "MissingEscrow",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NonceUsed",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "Reentrancy",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "TransferFailed",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "Unauthorized",
    "type": "error"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "escrowId",
        "type": "uint256"
      },
      {
        "indexed": true,
        "internalType": "address",
        "name": "party",
        "type": "address"
      },
      {
        "indexed": false,
        "internalType": "bytes32",
        "name": "reasonHash",
        "type": "bytes32"
      }
    ],
    "name": "Challenged",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "escrowId",
        "type": "uint256"
      },
      {
        "indexed": true,
        "internalType": "address",
        "name": "sponsor",
        "type": "address"
      },
      {
        "indexed": true,
        "internalType": "bytes32",
        "name": "manifestHash",
        "type": "bytes32"
      },
      {
        "indexed": false,
        "internalType": "bytes32",
        "name": "policyHash",
        "type": "bytes32"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "deposited",
        "type": "uint256"
      }
    ],
    "name": "EscrowFunded",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "escrowId",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint8",
        "name": "outcome",
        "type": "uint8"
      },
      {
        "indexed": false,
        "internalType": "bytes32",
        "name": "criterionHash",
        "type": "bytes32"
      },
      {
        "indexed": false,
        "internalType": "bytes32",
        "name": "reasonHash",
        "type": "bytes32"
      }
    ],
    "name": "ProposalRecorded",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "escrowId",
        "type": "uint256"
      },
      {
        "indexed": true,
        "internalType": "address",
        "name": "agent",
        "type": "address"
      }
    ],
    "name": "ReservationReleased",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "escrowId",
        "type": "uint256"
      },
      {
        "indexed": true,
        "internalType": "address",
        "name": "agent",
        "type": "address"
      }
    ],
    "name": "Reserved",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "escrowId",
        "type": "uint256"
      },
      {
        "indexed": true,
        "internalType": "address",
        "name": "authority",
        "type": "address"
      },
      {
        "indexed": false,
        "internalType": "uint8",
        "name": "stage",
        "type": "uint8"
      },
      {
        "indexed": false,
        "internalType": "uint8",
        "name": "outcome",
        "type": "uint8"
      },
      {
        "indexed": false,
        "internalType": "bytes32",
        "name": "reasonHash",
        "type": "bytes32"
      }
    ],
    "name": "ReviewRecorded",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "escrowId",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint8",
        "name": "status",
        "type": "uint8"
      },
      {
        "indexed": true,
        "internalType": "address",
        "name": "recipient",
        "type": "address"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "reward",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "primaryFee",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "backupFee",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "sponsorFeeRefund",
        "type": "uint256"
      }
    ],
    "name": "Settled",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "escrowId",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "bytes32",
        "name": "submissionHash",
        "type": "bytes32"
      },
      {
        "indexed": false,
        "internalType": "bytes32",
        "name": "evidenceRoot",
        "type": "bytes32"
      }
    ],
    "name": "Submitted",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "escrowId",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint8",
        "name": "result",
        "type": "uint8"
      },
      {
        "indexed": false,
        "internalType": "bytes32",
        "name": "evidenceRoot",
        "type": "bytes32"
      }
    ],
    "name": "VerificationRecorded",
    "type": "event"
  },
  {
    "inputs": [],
    "name": "DECISION_TYPEHASH",
    "outputs": [
      {
        "internalType": "bytes32",
        "name": "",
        "type": "bytes32"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "DOMAIN_SEPARATOR",
    "outputs": [
      {
        "internalType": "bytes32",
        "name": "",
        "type": "bytes32"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "VERIFICATION_TYPEHASH",
    "outputs": [
      {
        "internalType": "bytes32",
        "name": "",
        "type": "bytes32"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "components": [
          {
            "internalType": "uint256",
            "name": "escrowId",
            "type": "uint256"
          },
          {
            "internalType": "bytes32",
            "name": "taskHash",
            "type": "bytes32"
          },
          {
            "internalType": "bytes32",
            "name": "manifestHash",
            "type": "bytes32"
          },
          {
            "internalType": "bytes32",
            "name": "policyHash",
            "type": "bytes32"
          },
          {
            "internalType": "bytes32",
            "name": "submissionHash",
            "type": "bytes32"
          },
          {
            "internalType": "bytes32",
            "name": "evidenceRoot",
            "type": "bytes32"
          },
          {
            "internalType": "uint8",
            "name": "outcome",
            "type": "uint8"
          },
          {
            "internalType": "address",
            "name": "recipient",
            "type": "address"
          },
          {
            "internalType": "address",
            "name": "token",
            "type": "address"
          },
          {
            "internalType": "uint256",
            "name": "amount",
            "type": "uint256"
          },
          {
            "internalType": "address",
            "name": "authority",
            "type": "address"
          },
          {
            "internalType": "uint8",
            "name": "stage",
            "type": "uint8"
          },
          {
            "internalType": "uint256",
            "name": "nonce",
            "type": "uint256"
          },
          {
            "internalType": "uint64",
            "name": "expiry",
            "type": "uint64"
          },
          {
            "internalType": "bytes32",
            "name": "reasonHash",
            "type": "bytes32"
          }
        ],
        "internalType": "struct VectorPolicyEscrow.Decision",
        "name": "d",
        "type": "tuple"
      },
      {
        "internalType": "bytes",
        "name": "signature",
        "type": "bytes"
      }
    ],
    "name": "adjudicate",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "components": [
          {
            "internalType": "uint256",
            "name": "escrowId",
            "type": "uint256"
          },
          {
            "internalType": "bytes32",
            "name": "taskHash",
            "type": "bytes32"
          },
          {
            "internalType": "bytes32",
            "name": "manifestHash",
            "type": "bytes32"
          },
          {
            "internalType": "bytes32",
            "name": "policyHash",
            "type": "bytes32"
          },
          {
            "internalType": "bytes32",
            "name": "submissionHash",
            "type": "bytes32"
          },
          {
            "internalType": "bytes32",
            "name": "evidenceRoot",
            "type": "bytes32"
          },
          {
            "internalType": "uint8",
            "name": "result",
            "type": "uint8"
          },
          {
            "internalType": "uint256",
            "name": "nonce",
            "type": "uint256"
          },
          {
            "internalType": "uint64",
            "name": "expiry",
            "type": "uint64"
          }
        ],
        "internalType": "struct VectorPolicyEscrow.Verification",
        "name": "v",
        "type": "tuple"
      },
      {
        "internalType": "bytes",
        "name": "signature",
        "type": "bytes"
      }
    ],
    "name": "attestVerification",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      },
      {
        "internalType": "bytes32",
        "name": "reasonHash",
        "type": "bytes32"
      }
    ],
    "name": "challenge",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "components": [
          {
            "internalType": "bytes32",
            "name": "taskHash",
            "type": "bytes32"
          },
          {
            "internalType": "bytes32",
            "name": "manifestHash",
            "type": "bytes32"
          },
          {
            "internalType": "bytes32",
            "name": "policyHash",
            "type": "bytes32"
          },
          {
            "internalType": "bytes32",
            "name": "criteriaRoot",
            "type": "bytes32"
          },
          {
            "internalType": "address",
            "name": "token",
            "type": "address"
          },
          {
            "internalType": "address",
            "name": "agent",
            "type": "address"
          },
          {
            "internalType": "uint128",
            "name": "reward",
            "type": "uint128"
          },
          {
            "internalType": "uint128",
            "name": "primaryFee",
            "type": "uint128"
          },
          {
            "internalType": "uint128",
            "name": "backupFee",
            "type": "uint128"
          },
          {
            "internalType": "address",
            "name": "verifier",
            "type": "address"
          },
          {
            "internalType": "address",
            "name": "primaryReviewer",
            "type": "address"
          },
          {
            "internalType": "address",
            "name": "backupReviewer",
            "type": "address"
          },
          {
            "internalType": "uint64",
            "name": "submissionDeadline",
            "type": "uint64"
          },
          {
            "internalType": "uint64",
            "name": "verificationDeadline",
            "type": "uint64"
          },
          {
            "internalType": "uint64",
            "name": "proposalDeadline",
            "type": "uint64"
          },
          {
            "internalType": "uint64",
            "name": "challengeDeadline",
            "type": "uint64"
          },
          {
            "internalType": "uint64",
            "name": "primaryDeadline",
            "type": "uint64"
          },
          {
            "internalType": "uint64",
            "name": "backupDeadline",
            "type": "uint64"
          }
        ],
        "internalType": "struct VectorPolicyEscrow.Terms",
        "name": "t",
        "type": "tuple"
      }
    ],
    "name": "createEscrow",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      }
    ],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "components": [
          {
            "internalType": "uint256",
            "name": "escrowId",
            "type": "uint256"
          },
          {
            "internalType": "bytes32",
            "name": "taskHash",
            "type": "bytes32"
          },
          {
            "internalType": "bytes32",
            "name": "manifestHash",
            "type": "bytes32"
          },
          {
            "internalType": "bytes32",
            "name": "policyHash",
            "type": "bytes32"
          },
          {
            "internalType": "bytes32",
            "name": "submissionHash",
            "type": "bytes32"
          },
          {
            "internalType": "bytes32",
            "name": "evidenceRoot",
            "type": "bytes32"
          },
          {
            "internalType": "uint8",
            "name": "outcome",
            "type": "uint8"
          },
          {
            "internalType": "address",
            "name": "recipient",
            "type": "address"
          },
          {
            "internalType": "address",
            "name": "token",
            "type": "address"
          },
          {
            "internalType": "uint256",
            "name": "amount",
            "type": "uint256"
          },
          {
            "internalType": "address",
            "name": "authority",
            "type": "address"
          },
          {
            "internalType": "uint8",
            "name": "stage",
            "type": "uint8"
          },
          {
            "internalType": "uint256",
            "name": "nonce",
            "type": "uint256"
          },
          {
            "internalType": "uint64",
            "name": "expiry",
            "type": "uint64"
          },
          {
            "internalType": "bytes32",
            "name": "reasonHash",
            "type": "bytes32"
          }
        ],
        "internalType": "struct VectorPolicyEscrow.Decision",
        "name": "d",
        "type": "tuple"
      }
    ],
    "name": "decisionDigest",
    "outputs": [
      {
        "internalType": "bytes32",
        "name": "",
        "type": "bytes32"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      }
    ],
    "name": "finalizeProposal",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      }
    ],
    "name": "getEscrow",
    "outputs": [
      {
        "components": [
          {
            "components": [
              {
                "internalType": "bytes32",
                "name": "taskHash",
                "type": "bytes32"
              },
              {
                "internalType": "bytes32",
                "name": "manifestHash",
                "type": "bytes32"
              },
              {
                "internalType": "bytes32",
                "name": "policyHash",
                "type": "bytes32"
              },
              {
                "internalType": "bytes32",
                "name": "criteriaRoot",
                "type": "bytes32"
              },
              {
                "internalType": "address",
                "name": "token",
                "type": "address"
              },
              {
                "internalType": "address",
                "name": "agent",
                "type": "address"
              },
              {
                "internalType": "uint128",
                "name": "reward",
                "type": "uint128"
              },
              {
                "internalType": "uint128",
                "name": "primaryFee",
                "type": "uint128"
              },
              {
                "internalType": "uint128",
                "name": "backupFee",
                "type": "uint128"
              },
              {
                "internalType": "address",
                "name": "verifier",
                "type": "address"
              },
              {
                "internalType": "address",
                "name": "primaryReviewer",
                "type": "address"
              },
              {
                "internalType": "address",
                "name": "backupReviewer",
                "type": "address"
              },
              {
                "internalType": "uint64",
                "name": "submissionDeadline",
                "type": "uint64"
              },
              {
                "internalType": "uint64",
                "name": "verificationDeadline",
                "type": "uint64"
              },
              {
                "internalType": "uint64",
                "name": "proposalDeadline",
                "type": "uint64"
              },
              {
                "internalType": "uint64",
                "name": "challengeDeadline",
                "type": "uint64"
              },
              {
                "internalType": "uint64",
                "name": "primaryDeadline",
                "type": "uint64"
              },
              {
                "internalType": "uint64",
                "name": "backupDeadline",
                "type": "uint64"
              }
            ],
            "internalType": "struct VectorPolicyEscrow.Terms",
            "name": "terms",
            "type": "tuple"
          },
          {
            "internalType": "address",
            "name": "sponsor",
            "type": "address"
          },
          {
            "internalType": "address",
            "name": "agent",
            "type": "address"
          },
          {
            "internalType": "bytes32",
            "name": "submissionHash",
            "type": "bytes32"
          },
          {
            "internalType": "bytes32",
            "name": "evidenceRoot",
            "type": "bytes32"
          },
          {
            "internalType": "bytes32",
            "name": "proposalReason",
            "type": "bytes32"
          },
          {
            "internalType": "bytes32",
            "name": "proposalCriterion",
            "type": "bytes32"
          },
          {
            "internalType": "enum VectorPolicyEscrow.Result",
            "name": "verification",
            "type": "uint8"
          },
          {
            "internalType": "enum VectorPolicyEscrow.Outcome",
            "name": "proposal",
            "type": "uint8"
          },
          {
            "internalType": "enum VectorPolicyEscrow.Status",
            "name": "status",
            "type": "uint8"
          },
          {
            "internalType": "bool",
            "name": "sponsorChallenged",
            "type": "bool"
          },
          {
            "internalType": "bool",
            "name": "agentChallenged",
            "type": "bool"
          },
          {
            "internalType": "bool",
            "name": "primaryReviewed",
            "type": "bool"
          },
          {
            "internalType": "bool",
            "name": "backupReviewed",
            "type": "bool"
          }
        ],
        "internalType": "struct VectorPolicyEscrow.Escrow",
        "name": "",
        "type": "tuple"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      }
    ],
    "name": "needsReview",
    "outputs": [
      {
        "internalType": "bool",
        "name": "",
        "type": "bool"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "nextEscrowId",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      },
      {
        "internalType": "bool",
        "name": "release",
        "type": "bool"
      },
      {
        "internalType": "bytes32",
        "name": "criterionHash",
        "type": "bytes32"
      },
      {
        "internalType": "bytes32",
        "name": "reasonHash",
        "type": "bytes32"
      },
      {
        "internalType": "bytes32[]",
        "name": "criterionProof",
        "type": "bytes32[]"
      }
    ],
    "name": "propose",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      }
    ],
    "name": "refundNoSubmission",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      }
    ],
    "name": "releaseReservation",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      }
    ],
    "name": "reserve",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      },
      {
        "internalType": "bytes32",
        "name": "submissionHash",
        "type": "bytes32"
      },
      {
        "internalType": "bytes32",
        "name": "evidenceRoot",
        "type": "bytes32"
      }
    ],
    "name": "submit",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "address",
        "name": "",
        "type": "address"
      },
      {
        "internalType": "bytes32",
        "name": "",
        "type": "bytes32"
      }
    ],
    "name": "taskEscrows",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      }
    ],
    "name": "timeout",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "address",
        "name": "",
        "type": "address"
      },
      {
        "internalType": "uint256",
        "name": "",
        "type": "uint256"
      }
    ],
    "name": "usedNonces",
    "outputs": [
      {
        "internalType": "bool",
        "name": "",
        "type": "bool"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "components": [
          {
            "internalType": "uint256",
            "name": "escrowId",
            "type": "uint256"
          },
          {
            "internalType": "bytes32",
            "name": "taskHash",
            "type": "bytes32"
          },
          {
            "internalType": "bytes32",
            "name": "manifestHash",
            "type": "bytes32"
          },
          {
            "internalType": "bytes32",
            "name": "policyHash",
            "type": "bytes32"
          },
          {
            "internalType": "bytes32",
            "name": "submissionHash",
            "type": "bytes32"
          },
          {
            "internalType": "bytes32",
            "name": "evidenceRoot",
            "type": "bytes32"
          },
          {
            "internalType": "uint8",
            "name": "result",
            "type": "uint8"
          },
          {
            "internalType": "uint256",
            "name": "nonce",
            "type": "uint256"
          },
          {
            "internalType": "uint64",
            "name": "expiry",
            "type": "uint64"
          }
        ],
        "internalType": "struct VectorPolicyEscrow.Verification",
        "name": "v",
        "type": "tuple"
      }
    ],
    "name": "verificationDigest",
    "outputs": [
      {
        "internalType": "bytes32",
        "name": "",
        "type": "bytes32"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  }
] as const;

export const POLICY_STATUS = { Funded: 0, Reserved: 1, Submitted: 2, Released: 3, Refunded: 4, UnresolvedTimeout: 5 } as const;
export const POLICY_RESULT = { None: 0, Pass: 1, Fail: 2, Inconclusive: 3 } as const;
export const POLICY_OUTCOME = { None: 0, Release: 1, Refund: 2, Unresolved: 3 } as const;

export interface PolicyTerms {
  taskHash: Hex; manifestHash: Hex; policyHash: Hex; criteriaRoot: Hex;
  token: Address; agent: Address; reward: bigint; primaryFee: bigint; backupFee: bigint;
  verifier: Address; primaryReviewer: Address; backupReviewer: Address;
  submissionDeadline: bigint; verificationDeadline: bigint; proposalDeadline: bigint;
  challengeDeadline: bigint; primaryDeadline: bigint; backupDeadline: bigint;
}
export interface VerificationAttestation {
  escrowId: bigint; taskHash: Hex; manifestHash: Hex; policyHash: Hex;
  submissionHash: Hex; evidenceRoot: Hex; result: number; nonce: bigint; expiry: bigint;
}
export interface PolicyDecision {
  escrowId: bigint; taskHash: Hex; manifestHash: Hex; policyHash: Hex;
  submissionHash: Hex; evidenceRoot: Hex; outcome: number; recipient: Address;
  token: Address; amount: bigint; authority: Address; stage: number;
  nonce: bigint; expiry: bigint; reasonHash: Hex;
}
export function policyDomain(chainId: number, verifyingContract: Address) {
  return { name: "VectorPolicyEscrow", version: "1", chainId, verifyingContract } as const;
}
export const verificationTypes = {
  Verification: [
    { name: "escrowId", type: "uint256" }, { name: "taskHash", type: "bytes32" },
    { name: "manifestHash", type: "bytes32" }, { name: "policyHash", type: "bytes32" },
    { name: "submissionHash", type: "bytes32" }, { name: "evidenceRoot", type: "bytes32" },
    { name: "result", type: "uint8" }, { name: "nonce", type: "uint256" }, { name: "expiry", type: "uint64" },
  ],
} as const;
export const decisionTypes = {
  Decision: [
    { name: "escrowId", type: "uint256" }, { name: "taskHash", type: "bytes32" },
    { name: "manifestHash", type: "bytes32" }, { name: "policyHash", type: "bytes32" },
    { name: "submissionHash", type: "bytes32" }, { name: "evidenceRoot", type: "bytes32" },
    { name: "outcome", type: "uint8" }, { name: "recipient", type: "address" },
    { name: "token", type: "address" }, { name: "amount", type: "uint256" },
    { name: "authority", type: "address" }, { name: "stage", type: "uint8" },
    { name: "nonce", type: "uint256" }, { name: "expiry", type: "uint64" },
    { name: "reasonHash", type: "bytes32" },
  ],
} as const;
