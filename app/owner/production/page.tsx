import { Suspense } from 'react';
import ProductionApp from '@/components/production/ProductionApp';

export const metadata = { title: 'Production · Timbered ERP' };

/** The production module: new database only, no Google Sheets. */
export default function OwnerProductionPage() {
  return <Suspense><ProductionApp /></Suspense>;
}
