import type { Metadata } from 'next';
import { Library } from '@/features/documents/library';

export const metadata: Metadata = { title: 'Documents' };

export default function DocumentsPage() {
  return <Library />;
}
