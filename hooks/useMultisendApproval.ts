'use client';

import { useEffect } from 'react';
import { useAccount, useBytecode, useReadContract, useWriteContract, useWaitForTransactionReceipt } from 'wagmi';
import { NORMIES_CONTRACT, MULTISEND_ADDRESS, ERC721_ABI, hasCode } from '@/lib/contracts';

/**
 * The one-time approval a plain wallet gives the multisend contract. A wallet with code (a smart
 * account, or an EIP-7702 delegated wallet) sends direct transfers and needs none: `direct` is true.
 */
export function useMultisendApproval() {
  const { address } = useAccount();

  const code = useBytecode({ address, query: { enabled: !!address } });
  const direct = code.isSuccess && hasCode(code.data);

  const { data: approved, isLoading, refetch } = useReadContract({
    address: NORMIES_CONTRACT,
    abi: ERC721_ABI,
    functionName: 'isApprovedForAll',
    args: address ? [address, MULTISEND_ADDRESS] : undefined,
    query: { enabled: !!address },
  });

  const { writeContract, data: txHash, isPending: isApproving } = useWriteContract();

  const { isLoading: isConfirming, isSuccess: isConfirmed } = useWaitForTransactionReceipt({
    hash: txHash,
  });

  // Refetch approval status after confirmation
  useEffect(() => {
    if (isConfirmed) refetch();
  }, [isConfirmed, refetch]);

  function approve() {
    writeContract({
      address: NORMIES_CONTRACT,
      abi: ERC721_ABI,
      functionName: 'setApprovalForAll',
      args: [MULTISEND_ADDRESS, true],
    });
  }

  return {
    isApproved: direct || !!approved,
    direct,
    isChecking: isLoading || code.isLoading,
    approve,
    isApproving: isApproving || isConfirming,
  };
}
