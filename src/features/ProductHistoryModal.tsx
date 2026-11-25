import React from 'react';
import { Modal } from '../components/ui/Modal';
import { ProductStockHistoryPanel } from './ProductStockHistoryPanel';

interface ProductHistoryModalProps {
  open: boolean;
  productId: string | null;
  productLabel?: string;
  onClose: () => void;
}

export function ProductHistoryModal({
  open,
  productId,
  productLabel,
  onClose,
}: ProductHistoryModalProps) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={productLabel ? `Product stock history — ${productLabel}` : 'Product stock history'}
      subtitle="Switch product or business location below to track purchases, sales, returns, transfers, and adjustments."
      maxWidth="max-w-6xl"
    >
      {open && <ProductStockHistoryPanel initialProductId={productId} />}
    </Modal>
  );
}
