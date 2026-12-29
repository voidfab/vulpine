import { agentWorkspaceIdsFrom } from '../catalogPaths';

/** Load catalog agent workspace ids via Vite's eager glob, degrading to empty in non-Vite runtimes (Bun tests). */
export function loadAgentWorkspaceIds(): Set<string> {
  try {
    const modules = import.meta.glob<string>('../../../../catalog/agents/*/SYSTEM.md', {
      eager: true,
      query: '?raw',
      import: 'default',
    });
    return agentWorkspaceIdsFrom(Object.keys(modules));
  } catch {
    // REASON: import.meta.glob is unavailable outside Vite builds such as Bun tests
    return new Set();
  }
}
