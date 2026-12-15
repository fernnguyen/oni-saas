// Vendored from https://github.com/ptn1411/pay-personal @ 46242dfd7150ebb0f4c472bf39e334ac0d847113
// MIT License, Copyright (c) 2026 Pay Personal Contributors — see ./LICENSE.
// Local changes are marked "ONI:". Prefer syncing from upstream over editing here.
// ONI: types inlined from src/shared/types.ts
export type TransactionDirection = 'credit' | 'debit';
export interface ParsedTransactionResult {
  is_transaction: boolean;
  bank_code: string;
  bank_name: string;
  amount: number;
  transaction_type: TransactionDirection;
  order_id: string | null;
  reference_code: string | null;
  account_number: string | null;
  sender_name: string | null;
  sender_account: string | null;
  sender_bank: string | null;
  transaction_date: string | null;
  balance_after: number | null;
  description: string | null;
  raw_fields: Record<string, string>;
}
export interface ForwardConfirmationResult {
  isConfirmation: boolean;
  requestedBy: string | null;
  confirmationCode: string | null;
  confirmationLink: string | null;
}
