import { notFound } from 'next/navigation';

import { StoreView } from '@/components/store/store-view';
import { isStoreId, STORES } from '@/lib/constants';

export function generateStaticParams() {
  return STORES.map((store) => ({ store }));
}

// STORE DIRECTOR view.
export default async function StorePage({ params }: PageProps<'/magasins/[store]'>) {
  const { store } = await params;
  if (!isStoreId(store)) notFound();
  return <StoreView storeId={store} />;
}
