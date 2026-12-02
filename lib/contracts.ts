export const NORMIES_CONTRACT = '0x9eb6e2025b64f340691e424b7fe7022ffde12438' as const;

/**
 * ERC721Multisend: sends the caller's own tokens of one collection in one transaction. It is on the
 * Normies (ERC721C) transfer whitelist. It only serves a plain wallet (no code, no EIP-7702
 * delegation) that calls it directly; smart accounts send direct transfers instead.
 */
export const MULTISEND_ADDRESS = '0xc1DCb64ADC1eC0Fc21276c7D12eA78874777b59E' as const;

export const ERC721_ABI = [
  {
    name: 'isApprovedForAll',
    type: 'function',
    stateMutability: 'view',
    inputs: [
      { name: 'owner', type: 'address' },
      { name: 'operator', type: 'address' },
    ],
    outputs: [{ name: '', type: 'bool' }],
  },
  {
    name: 'setApprovalForAll',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'operator', type: 'address' },
      { name: 'approved', type: 'bool' },
    ],
    outputs: [],
  },
  {
    name: 'transferFrom',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'from', type: 'address' },
      { name: 'to', type: 'address' },
      { name: 'tokenId', type: 'uint256' },
    ],
    outputs: [],
  },
] as const;

/** The last error is the transfer validator's: the multisend is not on the collection's whitelist. */
export const MULTISEND_ABI = [
  {
    name: 'sendToOne',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'collection', type: 'address' },
      { name: 'to', type: 'address' },
      { name: 'ids', type: 'uint256[]' },
    ],
    outputs: [],
  },
  {
    name: 'sendToMany',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'collection', type: 'address' },
      { name: 'recipients', type: 'address[]' },
      { name: 'ids', type: 'uint256[]' },
    ],
    outputs: [],
  },
  { type: 'error', name: 'OnlyPlainWallet', inputs: [] },
  { type: 'error', name: 'NotAContract', inputs: [] },
  { type: 'error', name: 'LengthMismatch', inputs: [] },
  { type: 'error', name: 'CreatorTokenTransferValidator__CallerOrFromMustBeWhitelisted', inputs: [] },
] as const;

/** onERC721Received, and what a contract that takes ERC721s answers. */
export const ERC721_RECEIVED = '0x150b7a02' as const;
export const ERC721_RECEIVER_ABI = [
  {
    name: 'onERC721Received',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'operator', type: 'address' },
      { name: 'from', type: 'address' },
      { name: 'tokenId', type: 'uint256' },
      { name: 'data', type: 'bytes' },
    ],
    outputs: [{ name: '', type: 'bytes4' }],
  },
] as const;

/** Whether eth_getCode found code at an address. */
export const hasCode = (code: string | null | undefined): boolean => typeof code === 'string' && code.length > 2;

/** Whether that code is an EIP-7702 delegation: still a wallet held by a key. */
export const isDelegation = (code: string | null | undefined): boolean =>
  typeof code === 'string' && code.length === 48 && code.toLowerCase().startsWith('0xef0100');
