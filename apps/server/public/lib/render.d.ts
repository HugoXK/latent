/* Types for the console renderers. The module is plain ESM served to the browser;
   this declaration only exists so `tsc --noEmit` can type the node test that
   imports it. It is not served: STATIC_ROUTES lists assets one by one. */

import type { Translate } from "./i18n.js";

export interface LedgerActions {
  outcome?: { outcome: string; status?: string; reason?: string; claimId?: string } | null;
  attachSource?: (claimId: string, body: Record<string, unknown>) => Promise<void>;
  verifyClaim?: (claimId: string) => Promise<void>;
}

export interface Renderers {
  el(tag: string, attrs?: Record<string, unknown>, ...children: unknown[]): any;
  clear(node: any): any;
  safeUrl(value: unknown): string | null;
  num(value: unknown, digits?: number): string;
  renderAudit(audit: any, box: any): void;
  renderLedger(claims: any[], brief?: any, actions?: LedgerActions): void;
  renderBrief(brief: any, box: any, actions?: Record<string, any>): void;
  renderQuestion(
    box: any,
    question: any,
    blocking?: any[],
    actions?: Record<string, any>,
  ): void;
}

export interface AuditCache {
  invalidate(): void;
  read(ideaId: string, load: (ideaId: string) => Promise<any>, onPending?: (ideaId: string) => void): Promise<any>;
}

export function createAuditCache(): AuditCache;

export function briefStaleness(
  input: {
    idea?: { version: number } | null;
    brief?: { idea_version: number; compiled_at?: string | null } | null;
    gates?: Array<{ decided_at?: string | null }>;
    claims?: Array<{ verified_at?: string | null }>;
  },
  translate?: Translate,
): { kind: string; detail: string } | null;

export function createRenderers(doc?: any, translate?: Translate): Renderers;
