import { notFound } from 'next/navigation';

import { DeptView } from '@/components/store/dept-view';
import { DEPTS, isDeptId, isStoreId, STORES } from '@/lib/constants';

export function generateStaticParams() {
  return STORES.flatMap((store) => DEPTS.map((dept) => ({ store, dept })));
}

// Rayon drill-down: items, then fan chart per item.
export default async function DeptPage({ params }: PageProps<'/magasins/[store]/rayons/[dept]'>) {
  const { store, dept } = await params;
  if (!isStoreId(store) || !isDeptId(dept)) notFound();
  return <DeptView storeId={store} deptId={dept} />;
}
