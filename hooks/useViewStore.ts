import { useState } from 'react';
import { Product } from '../types';
import { ActiveView } from '../viewAccess';

export function useViewStore() {
  // The union used to be spelled out here and nowhere else, which is why no
  // screen could be checked against a role: there was no list to check against.
  // It now lives in viewAccess.ts beside the table of who may see each one.
  const [activeView, setActiveView] = useState<ActiveView>('MAIN');
  const [isShopperOpen, setIsShopperOpen] = useState(false);
  const [selectedProductDetail, setSelectedProductDetail] = useState<Product | null>(null);

  return {
    activeView,
    setActiveView,
    isShopperOpen,
    setIsShopperOpen,
    selectedProductDetail,
    setSelectedProductDetail
  };
}
