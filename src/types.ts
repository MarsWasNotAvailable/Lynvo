/**
 * A reserved, baked-in Skill that is NOT a label.
 * It marks an identity as a "jack-of-all-trades",
 * informing that the identity can be assigned to any kinds of tasks.
 * It is namespaced so it can never collide with a real label id.
 */
export const ALL_TRADE_SKILL = "lynvo:all-trade";

/**
 * All task priorities, in decreasing order of urgency (schema 3.1.0).
 * One-in-one with the Priority (type) values.
 */
export const PRIORITY_NAMES_ORDERED = [
  "urgent",
  "important",
  "normal",
  "optional",
] as const;

/** A task priority (schema 3.1.0 vocabulary, stored lowercase). */
export type Priority = (typeof PRIORITY_NAMES_ORDERED)[number];

/** Return true if the provided string matches strictly a Priority value. */
export const isPriority = (value: string): value is Priority => {
  return (PRIORITY_NAMES_ORDERED as readonly string[]).includes(value);
};

/** The priority of a task that has none (was `medium` on schema 3.0.0). */
export const DEFAULT_PRIORITY: Priority = "normal";

/**
 * Normalize a stored / incoming priority to the lowercase 3.1.0 vocabulary.
 * Legacy 3.0.0 values (high/medium/low) are read as synonyms of the
 * new ones; anything unrecognized falls back to DEFAULT_PRIORITY.
 */
export const normalizePriority = (value: string): Priority => {
  switch (value.toLowerCase()) {
    case "urgent":
      return "urgent";
    case "important":
    case "high":
      return "important";
    case "normal":
    case "medium":
      return "normal";
    case "optional":
    case "low":
      return "optional";
    default:
      return DEFAULT_PRIORITY;
  }
};

/**
 * Panels of the board, in top-bar order.
 * The stable English `name` values match the `lynvo.visiblePanels` setting
 * (compared case-insensitively); the `id` values drive the webview routing.
 * This is the single source of truth shared by the host and the webview:
 * adding a new panel only requires adding it here.
 */
export const LYNVO_PANELS = [
  { id: "board", name: "Board" },
  { id: "table", name: "Table" },
  { id: "map", name: "Map" },
  { id: "calendar", name: "Calendar" },
  { id: "eisenhower", name: "Eisenhower" },
  { id: "activity", name: "Activity" },
  { id: "conflicts", name: "Conflicts" },
  { id: "insights", name: "Insights" },
  { id: "labels", name: "Labels" },
  { id: "identities", name: "Identities" },
] as const;

/** The panel identifiers, in top-bar order. */
export const LYNVO_PANELS_ID = LYNVO_PANELS.map((panel) => panel.id);

/** A board panel identifier. */
export type LynvoView = (typeof LYNVO_PANELS)[number]["id"];

/** Fallback panel used when a requested panel is not visible (lynvo.visiblePanels setting). */
export const LYNVO_PANELS_VISIBLE_FALLBACK: LynvoView = "board";

/**
 * A `LynvoIdentity` contains :
 * a generated `id` like `id-mur3r8ds-vow62vvv`,
 * with a fancy name like `John`,
 * which resides in a Domain like `john-doe-1234`,
 * and that Domain might be sourced locally or remoteley (`local` vs `github`).
 * A user `John` owning the account `john-doe-1234@github.com`,
 * might be visualized as `John@john-doe-1234` in this internal system;
 * and its local Agent might be visualized as `Agent@john-doe-1234`.
 * This concept can be expanded to companies like, for example :
 * `wile@acme` and `raplh@acme` employees belonging to the same Domain `acme`.
 */
export interface LynvoIdentity {
  id: string;
  displayName: string;
  /** Domain Provider - Where does the domain comes from: "local" | "github" | "gitlab" ? */
  source: string;
  /** Domain Name - What group does the Identity belongs to : "acme" | "a-github-username" ? */
  sourceId: string;
  createdAt: number;
  /**
   * Optional skills bound to existing labels (id - not display names)
   * and the reserved {@link ALL_TRADE_SKILL} token.
   * When set as `undefined`, the identity declares no skills
   * and the identity must not be considered for automated tasks assignment.
   */
  skills?: string[];
}

/**
 * A domain is used to group identities.
 * The "local" domain always exists.
 * Remote domains are created by authenticating with a provider
 * (the account name becomes the domain);
 * Local domains are created through the Manage Identity panel
 * (their uniqueness outside the project cannot be guaranteed).
 */
export interface LynvoDomain {
  name: string;          // "local" | "acme" (unique, used as the key)
  provider?: string;     // "github" | "gitlab" for third-party domains; absent for text domains
  providerId?: string;   // Provider account id (e.g. GitHub numeric id)
  createdAt: number;     // Unix timestamp in milliseconds
}

export interface CodeReference {
  filePath: string;
  /** Unique Lynvo TODO marker token embedded in the source file (preferred). */
  todoId?: string;
  /** Legacy line-based reference, kept for backward compatibility with old boards. */
  lineStart?: number;
  lineEnd?: number;
}

export interface LynvoColumn {
  id: string;
  title: string;
  color: string;
  position: number;
}

export interface LynvoLabel {
  id: string;
  name: string;
  color: string;
}

export interface LynvoChecklistItem {
  id: string;
  text: string;
  done: boolean;
  createdAt: number;
  updatedAt: number;
}

export type LynvoTaskRelationType = "blocks" | "blocked-by" | "related" | "duplicates";

/**
 * How a task card is rendered in the Board/Table view:
 * `collapsed` (densest, key properties only), `normal` (standard), or `full` (everything, untruncated).
 * A per-user display preference, persisted in the extension's workspace state.
 */
export type LynvoTaskView = "collapsed" | "normal" | "full";

export interface LynvoTaskRelation {
  id: string;
  type: LynvoTaskRelationType;
  targetTaskId: string;
  createdAt: number;
}

export type LynvoActivityType =
  | "task_created"
  | "task_updated"
  | "task_renamed"
  | "task_moved"
  | "task_deleted"
  | "link_added"
  | "link_removed"
  | "column_created"
  | "column_updated"
  | "column_renamed"
  | "column_color_changed"
  | "column_deleted"
  | "label_created"
  | "label_renamed"
  | "label_color_changed"
  | "label_deleted"
  | "checklist_added"
  | "checklist_updated"
  | "checklist_renamed"
  | "checklist_completed"
  | "checklist_reopened"
  | "checklist_deleted"
  | "relation_added"
  | "relation_deleted"
  | "relation_block_added"
  | "relation_block_deleted"
  | "relation_blockedby_added"
  | "relation_blockedby_deleted"
  | "relation_duplicates_added"
  | "relation_duplicates_deleted"
  | "relation_updated"
  | "relation_blockedby_updated"
  | "relation_duplicates_updated"
  | "identity_created"
  | "identity_renamed"
  | "identity_deleted"
  | "domain_created"
  | "domain_deleted"
  | "duedate_updated"
  | "duedate_deleted"
  | "priority_updated"
  ;

export interface LynvoActivity {
  id: string;
  type: LynvoActivityType;
  message: string;
  createdAt: number;
  /** Identity ID (stored in identities.json) that performed the action; undefined = anonymous. */
  actor?: string;
  taskId?: string;
  targetTaskId?: string;
  metadata?: Record<string, string | number | boolean | null>;
}

export type LynvoSyncStatus =
  | "idle"
  | "pending"
  | "syncing"
  | "synced"
  | "offline"
  | "failed"
  | "conflict";

export interface LynvoSyncMetadata {
  branch: string;
  status: LynvoSyncStatus;
  pendingChanges: boolean;
  lastSyncAt: number | null;
  lastRemoteCommit: string | null;
  message?: string;
  updatedAt: number;
}

export interface LynvoTombstone {
  id: string;
  entityType: "task" | "column" | "label" | "identity" | "domain";
  entityId: string;
  deletedAt: number;
  /** Identity ID (stored in identities.json) that deleted the entity; undefined = anonymous. */
  deletedBy?: string;
}

export interface LynvoConflict {
  id: string;
  entityType: "task";
  entityId: string;
  field: "title" | "description" | "status" | "priority" | "dueDate";
  localValue: string | number | null;
  remoteValue: string | number | null;
  createdAt: number;
  resolved: boolean;
}

export interface LynvoTask {
  id: string;
  title: string;
  description: string;
  status: string;
  /** Identity ID (stored in identities.json) that created the task; undefined = anonymous. */
  createdBy?: string;
  /** Identity ID (stored in identities.json) that last modified the task; undefined = anonymous. */
  lastModifiedBy?: string;
  createdAt: number;
  updatedAt: number;
  codeReference?: CodeReference;
  position?: number;
  labelIds?: string[];
  /** Guaranteed by the load-time integrity check (legacy values normalized, missing = default). */
  priority: Priority;
  dueDate?: number;
  checklist?: LynvoChecklistItem[];
  relations?: LynvoTaskRelation[];
  /** Identity ID of the assigned worker (references identities.json). */
  assigneeId?: string;
}

export interface LynvoBoard {
  version: string;
  columns: Record<string, LynvoColumn>;
  tasks: Record<string, LynvoTask>;
  labels?: Record<string, LynvoLabel>;
  /** Presence: identity ID (identities.json) -> lastSeenAt (Unix ms). */
  users?: Record<string, number>;
  identities?: Record<string, LynvoIdentity>;
  domains?: Record<string, LynvoDomain>;
  activity?: Record<string, LynvoActivity>;
  sync?: LynvoSyncMetadata;
  tombstones?: Record<string, LynvoTombstone>;
  conflicts?: Record<string, LynvoConflict>;
}
