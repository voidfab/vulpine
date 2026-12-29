import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { cleanDisplayMultilineText, cleanDisplayText } from './displaySanitize';

/** Rich formatting is a local enhancement; callers supply the already-normalized current words. */
export function MarkdownRenderer({ text }: { text: string }) {
  const safeText = typeof text === 'string' ? cleanDisplayMultilineText(text) : '';
  return <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
    a: ({ children }) => <>{children}</>,
    img: ({ alt }) => <>{typeof alt === 'string' ? cleanDisplayText(alt) : ''}</>,
  }}>{safeText}</ReactMarkdown>;
}
