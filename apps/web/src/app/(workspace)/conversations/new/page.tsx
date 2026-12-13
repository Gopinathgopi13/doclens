import type { Metadata } from 'next';
import { z } from 'zod';
import { ChatView } from '@/features/conversations/chat-view';

export const metadata: Metadata = { title: 'New conversation' };

const idsSchema = z.array(z.uuid()).max(20);

/** `?documents=<id>[,<id>…]` preselects the scope (e.g. "Start conversation" in the library). */
export default async function NewConversationPage({
  searchParams,
}: {
  searchParams: Promise<{ documents?: string | string[] }>;
}) {
  const raw = (await searchParams).documents;
  const parsed = idsSchema.safeParse(typeof raw === 'string' ? raw.split(',') : []);
  const initialScope = parsed.success ? parsed.data : [];
  return (
    <ChatView
      key={initialScope.join(',') || 'new'}
      conversationId={null}
      initialScope={initialScope}
    />
  );
}
