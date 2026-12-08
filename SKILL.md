---
name: lynvo
description: Local-first Kanban board extension. Use when creating, editing, or managing tasks, columns, labels, checklists, or sync operations in a workspace with .vscode/lynvo/
license: MIT
---

# Lynvo Integration Skill

Use this skill when working on projects that have the **Lynvo** VS Code extension installed. Lynvo is a local-first Kanban project board that stores data in `.vscode/lynvo/` and syncs via a Git shadow branch (`lynvo-sync`).

## When to Use

- The workspace contains `.vscode/lynvo/` directory
- The user wants tasks tracked on the Lynvo board
- You are planning multi-step work and want progress visible on the board
- The user explicitly asks you to use Lynvo for task tracking

## Data Storage Structure

All board data lives in `.vscode/lynvo/` within the workspace root:

```
.vscode/lynvo/
  board.json          # Schema version + labels registry
  columns.json        # Board columns (id, title, color, position)
  users.json          # Presence: identity ID -> lastSeenAt (Unix ms)
  identities.json     # Known identities + domains registry (display name, source, domain, skills)
  settings.json       # User settings (currently empty object)
  tasks/
    {taskId}.json     # One JSON file per task
  comments/           # Reserved for future comments feature
  activity/
    {activityId}.json # One JSON file per activity log entry
  metadata/
    sync.json         # Sync state (status, lastSyncAt, branch, pendingChanges)
    tombstones.json   # Soft-deleted entities (task, column, label)
    conflicts.json    # Unresolved sync conflicts by field
    version.json      # Schema version marker
```

## Complete Type Definitions

### LynvoBoard (assembled from modular files)

```typescript
interface LynvoBoard {
  version: string;              // "3.1.0"
  columns: Record<string, LynvoColumn>;
  tasks: Record<string, LynvoTask>;
  labels?: Record<string, LynvoLabel>;      // Optional — filled with defaults on load
  users?: Record<string, LynvoPresenceUser>; // Optional — filled with defaults on load
  identities?: Record<string, LynvoIdentity>; // Optional — known workers (humans, agents)
  domains?: Record<string, LynvoDomain>;      // Optional — identity domains; "local" always present
  activity?: Record<string, LynvoActivity>;  // Optional — filled with defaults on load
  sync?: LynvoSyncMetadata;                  // Optional — filled with defaults on load
  tombstones?: Record<string, LynvoTombstone>; // Optional — filled with defaults on load
  conflicts?: Record<string, LynvoConflict>;   // Optional — filled with defaults on load
}
```

### LynvoColumn

```typescript
interface LynvoColumn {
  id: string;       // e.g. "todo", "in-progress", "done"
  title: string;    // e.g. "To Do", "In Progress", "Done"
  color: string;    // CSS color or VS Code theme variable
  position: number; // Sort order (0 = leftmost)
}
```

### LynvoTask

```typescript
interface LynvoTask {
  id: string;                          // Format: "task-{base36timestamp}-{random8}"
  title: string;
  description: string;                 // Markdown: lists, checklists, code, links, quotes
  status: string;                      // Column id reference
  createdBy?: string;                  // Identity ID (from identities.json); undefined = anonymous
  lastModifiedBy?: string;             // Identity ID (from identities.json); undefined = anonymous
  createdAt: number;                   // Unix timestamp in milliseconds
  updatedAt: number;                   // Unix timestamp in milliseconds
  position?: number;                   // Order within the column (defaults to createdAt)
  labelIds?: string[];                 // Array of label IDs from board.json labels
  priority: "urgent" | "important" | "normal" | "optional";  // required (guaranteed on load); new terms as of schema 3.1.0, the legacy "high"/"medium"/"low" values are read as synonyms from "important" to "optional"
  dueDate?: number;                    // Unix timestamp in milliseconds
  codeReference?: {                    // Link to source code location
    filePath: string;                  // Relative path from workspace root
    todoId?: string;                   // Unique Lynvo TODO marker token embedded in the file (preferred)
    lineStart?: number;                // Legacy 1-based line number (backward compatibility only)
    lineEnd?: number;                  // Legacy 1-based line number (backward compatibility only)
  };
  checklist?: LynvoChecklistItem[];
  relations?: LynvoTaskRelation[];
  assigneeId?: string;               // Identity ID of the assigned worker (references identities.json)
}
```

### LynvoChecklistItem

```typescript
interface LynvoChecklistItem {
  id: string;        // Format: "check-{base36timestamp}-{random8}"
  text: string;
  done: boolean;
  createdAt: number;
  updatedAt: number;
}
```

### LynvoTaskRelation

```typescript
interface LynvoTaskRelation {
  id: string;          // Format: "rel-{base36timestamp}-{random8}"
  type: "blocks" | "blocked-by" | "related" | "duplicates";
  targetTaskId: string;
  createdAt: number;
}
```

### LynvoLabel

```typescript
interface LynvoLabel {
  id: string;    // Format: "label-{base36timestamp}-{random8}"
  name: string;
  color: string; // Hex color e.g. "#f85149"
}
```

### LynvoActivity

```typescript
interface LynvoActivity {
  id: string;          // Format: "activity-{base36timestamp}-{random8}"
  type: LynvoActivityType;
  message: string;     // Human-readable description
  createdAt: number;
  actor?: string;      // Identity ID (identities.json); undefined = anonymous
  taskId?: string;     // Primary task affected
  targetTaskId?: string; // Secondary task (for relations)
  metadata?: Record<string, string | number | boolean | null>;
}
```

### LynvoActivityType Values

Message format convention (all relation/state symbols are 3-char for easy global search):
`"task" <+> "task"` is adding a relation between two tasks;
`"task" <-> "task"` is removing a relation between two tasks;
`"task" <=> "task"` is the generic catch-all meaning "these two tasks are related";
`"old"  ==> "new"` is a state change (a rename);
`"task" ::: "item"` is membership (an item on its task);
`"task" <@> "name"` is an assignment (a task attached to an identity).
Column items are wrapped with square brackets : [...] .
Task items are wrapped with curly brackets : {...} .
Checklist items are wrapped with parenthesis : (...) .
Labels items are wrapped with the number symbol : #...# .
Anything else would be wrapped with quotes : “...” .

| Value | When to Use |
|---|---|
| `task_created` | New task created |
| `task_updated` | Task description, labels, priority, or **assignee** changed; an assignment shows as `task <@> identity` (deprecated for title changes — use `task_renamed`) |
| `task_renamed` | Task title renamed, shown as `"old" ==> "new"` |
| `task_moved` | Task moved between columns or reordered within column, shown as `{task} ==> [column]` |
| `task_deleted` | Task removed |
| `duedate_updated` | Task's due date set or changed (Calendar day-cell drop), shown as `{task} ::: date` |
| `duedate_deleted` | Task's due date cleared (dropped onto the Tray cell, or via the overdue nudge), shown as `{task}` |
| `priority_updated` | Task's priority changed (Eisenhower quadrant drop), shown as `{task} ::: priority` |
| `link_added` | Task's code TODO marker/reference added, shown as `{task}` (filePath stored in `metadata`) |
| `link_removed` | Task's code TODO marker/reference removed (task stays on the board) |
| `column_created` | New board column added |
| `column_updated` | Generic column edit (planned for deprecation — use `column_renamed` / `column_color_changed`) |
| `column_renamed` | Column title renamed, shown as `"old" ==> "new"` |
| `column_color_changed` | Column color changed |
| `column_deleted` | Column removed |
| `label_created` | New label added |
| `label_renamed` | Label name renamed, shown as `#old# ==> #new#` |
| `label_color_changed` | Label color changed, shown as `#label_name#` |
| `label_deleted` | Label removed |
| `checklist_added` | Checklist item added to task, shown as `"task" ::: item` |
| `checklist_updated` | Checklist item text edited (planned for deprecation — use `checklist_renamed`) |
| `checklist_renamed` | Checklist item text renamed, shown as `"old" ==> "new"` |
| `checklist_completed` | Checklist item marked done, shown as `"task" ::: item` |
| `checklist_reopened` | Checklist item marked not-done (reopened), shown as `"task" ::: item` |
| `checklist_deleted` | Checklist item removed from task |
| `relation_added` | "related" relation created (legacy catch-all for relations), shown as `"task" <+> "task"` |
| `relation_deleted` | "related" relation removed (legacy catch-all for relations), shown as `"task" <-> "task"` |
| `relation_block_added` | **legacy** — a "blocks" relation created (pre-schema-3.0.0 logs), shown as `"task" <+> "task"` |
| `relation_block_deleted` | **legacy** — a "blocks" relation removed (pre-schema-3.0.0 logs), shown as `"task" <-> "task"` |
| `relation_blockedby_added` | a blocked-by edge added — logged for **both** the `blocks` and `blocked-by` types (they are the same edge, schema 3.0.0), shown as `"task" <+> "task"` |
| `relation_blockedby_deleted` | a blocked-by edge removed — logged for **both** the `blocks` and `blocked-by` types, shown as `"task" <-> "task"` |
| `relation_duplicates_added` | "duplicates" relation created, shown as `"task" <+> "task"` |
| `relation_duplicates_deleted` | "duplicates" relation removed, shown as `"task" <-> "task"` |
| `identity_created` | New identity registered, shown as `"name"@"domain"` |
| `identity_renamed` | Identity display name renamed, shown as `"old"@domain ==> "new"@domain` |
| `identity_deleted` | Identity removed (its task assignments are cleared), shown as `"name"@"domain"` |
| `domain_created` | New domain registered, shown as `"domain"` |
| `domain_deleted` | Domain removed (its identities are re-homed to `local` or deleted with it), shown as `"domain"` |

Note: the three `*_updated` types above are kept only for backward compatibility with existing activity logs, or at worst a default case where the specific type cannot be specified;
any new activity should use the specific `*_renamed` / `column_color_changed` types.
Likewise, `relation_added` / `relation_deleted` are specific to the "related" type (kept for legacy "related" entries).
Since schema 3.0.0, `blocks` and `blocked-by` are the **same edge**, so both log `relation_blockedby_added` / `relation_blockedby_deleted`;
`relation_block_added` / `relation_block_deleted` are kept only for pre-3.0.0 logs.
The `type` value stored in JSON is never localized — only its UI badge label is.

### LynvoSyncMetadata

```typescript
interface LynvoSyncMetadata {
  branch: string;              // "lynvo-sync"
  status: "idle" | "pending" | "syncing" | "synced" | "offline" | "failed" | "conflict";
  pendingChanges: boolean;
  lastSyncAt: number | null;
  lastRemoteCommit: string | null;
  message?: string;
  updatedAt: number;
}
```

### LynvoTombstone

```typescript
interface LynvoTombstone {
  id: string;              // "{entityType}-{entityId}"
  entityType: "task" | "column" | "label";
  entityId: string;
  deletedAt: number;
  deletedBy?: string;      // Identity ID (identities.json); undefined = anonymous
}
```

### LynvoConflict

```typescript
interface LynvoConflict {
  id: string;              // "task-{taskId}-{field}"
  entityType: "task";
  entityId: string;        // taskId
  field: "title" | "description" | "status" | "priority" | "dueDate";
  localValue: string | number | null;
  remoteValue: string | number | null;
  createdAt: number;
  resolved: boolean;
}
```

### Presence (`users` in board metadata / `users.json`)

```typescript
users?: Record<string, number>;  // identity ID -> lastSeenAt (Unix ms), active if within last 5 minutes
```

> **Scope note:** the legacy *display* shape `LynvoUser` (`{ githubId, username, avatarUrl? }`) is fully phased out as of schema 3.0.0. The activity `actor`, the tombstone `deletedBy`, the presence entries and the task `createdBy`/`lastModifiedBy` all store a plain identity ID now (`undefined` = anonymous); display names are resolved from `identities.json` at render time. Boards on an older schema keep the legacy `{ githubId, username }` objects until the user confirms the "Update data" migration, which converts them (matching an existing identity by name/domain, or materializing one).

### LynvoDomain

A **domain** groups identities — think of it as a "company" or organization. `local` always exists and holds ad-hoc identities. A domain is created either by typing a name (a *text domain*) or by signing in with a third-party provider, where the provider account name becomes the domain name (e.g. a GitHub username).

```typescript
interface LynvoDomain {
  name: string;        // Unique key: "local" | "acme" | a GitHub username | …
  provider?: string;   // "github" | "gitlab" for third-party domains; absent for text domains
  providerId?: string; // Provider account id (e.g. GitHub numeric id)
  createdAt: number;   // Unix timestamp in milliseconds
}
```

Domains are stored in `identities.json` (keyed by `name`) alongside the identities registry, so they team-sync for free.

> **Deletion:** the `local` domain is a protected fallback and cannot be removed. A domain with no identities is removed outright. When a domain holds identities, the user chooses: **delete** those identities too (which unassigns their tasks), or **re-home** them onto `local` (preserving them and their assignments).

### LynvoIdentity

```typescript
interface LynvoIdentity {
  id: string;          // Format: "id-{base36timestamp}-{random8}" — project-unique, opaque
  displayName: string; // Human-readable name shown on the board (e.g. "John", "Agent")
  source: string;      // Provider/kind: "local" | "github" | "gitlab"
  sourceId: string;    // The domain the identity belongs to (e.g. "acme", or a GitHub username)
  createdAt: number;   // Unix timestamp in milliseconds
  skills?: string[];   // Optional — label ids the identity can work on, plus the reserved "lynvo:all-trade" token
}
```

**Design notes:**
- Identity is a **trust-based** project record. No encryption, no central registry.
- The ID is project-unique and opaque. `source` is the **domain provider** (`local`, `github`, `gitlab`); `sourceId` is the **domain** the identity belongs to (see `LynvoDomain`), e.g. `acme` or a GitHub username. `displayName` is the human name the user types.
- Only the **display name** is editable in the Lynvo UI; `source` (provider) and `sourceId` (domain) are set at creation and locked.
- The "my identity" pointer is stored per-machine in VS Code workspace state (`lynvo.activeIdentityId`), not in the JSON.
- Display names are case-insensitively unique per project; "Unassigned" is reserved.
- Tasks reference an identity via `assigneeId` (optional). When absent, the task is unassigned.
- Tasks also store the identity ID directly in `createdBy`/`lastModifiedBy` (`undefined` = anonymous). Legacy `{ githubId, username }` objects in these fields are auto-converted to identity IDs on load (matched by name/source, or an identity is created) — no manual migration needed.

## Default Board State

### Default Columns

| ID | Title | Color |
|---|---|---|
| `todo` | To Do | `var(--vscode-charts-blue)` |
| `in-progress` | In Progress | `var(--vscode-charts-yellow)` |
| `done` | Done | `var(--vscode-charts-green)` |

### Default Labels

| ID | Name | Color |
|---|---|---|
| `bug` | Bug | `#f85149` |
| `feat` | Feature | `#a371f7` |

## ID Generation

All IDs follow the pattern: `{prefix}-{base36timestamp}-{random8chars}`

Generate them like this:
- **Timestamp**: `Date.now().toString(36)`
- **Random**: `Math.random().toString(36).slice(2, 10)`
- **Prefixes**: `task`, `col`, `label`, `check`, `rel`, `activity`, `id`

Examples:
- Task: `task-m5xk2abc-d7f3g9h1`
- Column: `col-m5xk2def-a1b2c3d4`
- Label: `label-m5xk2ghi-e5f6g7h8`
- Checklist: `check-m5xk2jkl-i9j0k1l2`
- Relation: `rel-m5xk2mno-m3n4o5p6`
- Activity: `activity-m5xk2pqr-q7r8s9t0`
- Identity: `id-m5xk2stu-r1s2t3u4`

## Task Attribution for Agent Operations

When creating or modifying task files directly, set `createdBy` and `lastModifiedBy` to your identity's ID from `identities.json`:

```json
"createdBy": "id-m5xk2stu-r1s2t3u4",
"lastModifiedBy": "id-m5xk2stu-r1s2t3u4"
```

If you were not given an identity (ad-hoc agent edits), leave both fields unset (absent) — the task is then anonymous. The legacy `{ "githubId": …, "username": … }` object shape is still read: the extension auto-converts it to an identity ID on load (matching an existing identity by display name or source ID, or creating one), so you do not need to migrate it by hand.

## Agents & Assignees

Identities are the project's known workers — humans or generative agents. A task's `assigneeId` field references an identity's `id`; when absent, the task is unassigned.

**How identities are created:**
- A **Lynvo user** creates identities through the UI (the *Manage Identities* panel via `lynvo.openIdentities`, or the `lynvo.createIdentity` command) and then communicates the identity's **ID** to the agents. In the panel, the user first **adds a domain** (by typing a name, or by signing in to a third-party provider whose account name becomes the domain — e.g. a GitHub username), then adds identities into a chosen domain (default `local`). Creating an identity does **not** make it current: the user then chooses which identity signs (the *Active* radio in the panel, or `lynvo.setIdentity`). The *current identity* signs `createdBy`/`lastModifiedBy` (stored as its ID, `undefined` when anonymous) and the activity `actor`, the tombstone `deletedBy` and the presence entry for every operation performed through the extension — all stored as its identity ID.
- An **Agent-Manager** may instead create identities by editing `.vscode/lynvo/identities.json` directly (the file holds `{ identities: { … }, domains: { … } }`; add an identity under `identities` keyed by a generated `id-…` ID with `displayName`, `source` (provider: `local`/`github`/`gitlab`), `sourceId` (domain name), `createdAt`, and register the domain under `domains` if it isn't there), commit it, and pass the identity ID to the Agent-Workers.

**Agent-Workers** set the task's `assigneeId` field to the identity ID they were given, e.g. `"assigneeId": "id-m5xk2stu-r1s2t3u4"`.

**Caution for Agent-Managers:** do not overload `identities.json` with duplicate or near-duplicate names, and do not register one-off delegated sub-agents. An identity is a *personification* — a somewhat unique avatar that persists across the project (e.g. "John", "Build Bot", "Agent-1"), not a per-run session name.

**Skills (bound to labels):**
An identity may carry a `skills` array (optional). Each entry is either the id of an existing **label** (from `board.json`), or the reserved baked-in token **`lynvo:all-trade`** (a "jack-of-all-trades" generalist; it is *not* a label).
- **All-Trade is mutually exclusive with specific skills:** an identity is either a generalist (`["lynvo:all-trade"]`) *or* a specialist (a list of label ids) — not both. Selecting All-Trade in the UI clears any specific skills (the label bubbles are then greyed out; turn All-Trade off to pick specifics again). A generalist covers "even the new kinds that might be added later."
- When `skills` is absent or empty, external auto-assignment tools **must not** use that identity for automatic assignment.
- A Lynvo user sets skills in the *Manage Identities* panel: each identity row has a **Skills** button (e.g. `3 Skills`, or just `Skills` when none) that opens a bubble picker of the existing labels plus **All-Trade**, with **Clear**/**Save**/**Cancel**. While All-Trade is selected the label bubbles are greyed out (disabled).
- The *Labels* panel shows each label's identity coverage as `N users` next to its `N tasks`. The *Insights* **Workforce spread** card shows the total **identities** count, a *Tasks by label* tube, an *Identities by skill* tube (All-Trade as its own segment), and a per-label **ratio** row `tasks : skills` (e.g. `UI 1:1`, `CI 12:0`).
- **Ratio / FTE model:** an identity is one worker; its capacity is split equally across the skills it covers. A specialist with *N* skills contributes `1/N` to each; an All-Trade (generalist) splits across *every* label, so it reports as a fraction `1/(total labels)` on each. This avoids over-counting a multi-skill identity as a full worker on each skill.
- An **Agent-Manager** can set skills directly by adding the `skills` array to the identity in `identities.json` (either `"lynvo:all-trade"` *or* label ids — not both), commit, and pass the identity ID to the Agent-Workers.

## Field Defaults (Board Integrity)

The extension fills missing fields on load via `ensureBoardIntegrity()`. You can omit these when creating tasks:

| Field | Default if missing |
|---|---|
| `position` | `createdAt` timestamp |
| `labelIds` | `[]` (empty array) |
| `priority` | `"normal"` |
| `checklist` | `[]` (empty array) |
| `relations` | `[]` (empty array) |
| `createdBy` | unset (means anonymous) |
| `lastModifiedBy` | copies `createdBy` |
| `updatedAt` | copies `createdAt` |

If a task's `status` references a deleted column, it is reassigned to the leftmost column.

## How to Create and Manage Tasks

### Option A: Via VS Code Commands (Preferred when inside VS Code)

| Command | Purpose |
|---|---|
| `lynvo.quickCreateTask` | Create task via interactive input prompts |
| `lynvo.promoteTodo` | Promote selected TODO/IDEA/FIXME comments into tasks (each gets a unique marker + `codeReference.todoId`); the comment body is captured as the task's editable description, any `[ ]`/`[x]` checklist items and `[!]`/`[&]`/`[|]`/`[=]` relation lines become the task's checklist and relations, and a `[@]` identity line sets the task's assignee |
| `lynvo.openBoard` | Open the Kanban board webview |
| `lynvo.openTable` | Open the table view webview |
| `lynvo.openMap` | Open the task map view webview |
| `lynvo.openCalendar` | Open the calendar view webview |
| `lynvo.openEisenhower` | Open the Eisenhower matrix view webview |
| `lynvo.openActivity` | Open the activity feed webview |
| `lynvo.openConflicts` | Open the conflict center webview |
| `lynvo.openLabels` | Open the labels manager webview |
| `lynvo.openInsights` | Open the insights/metrics webview |
| `lynvo.syncBoard` | Trigger manual shadow-branch sync |
| `lynvo.openIdentities` | Open the Manage Identities panel (view, add, remove, rename; set current identity) |
| `lynvo.createIdentity` | Create a new identity (local or GitHub-sourced); it does **not** become current |
| `lynvo.setIdentity` | Make an existing identity the current one (signs `createdBy`/`lastModifiedBy`) |
| `lynvo.installSkills` | Reinstall bundled Lynvo agent skills into supported agent locations |

### Option B: Direct JSON File Manipulation

When operating outside VS Code or when commands are unavailable, create/edit task files directly.

#### Step 1: Generate IDs

```
taskId = "task-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10)
activityId = "activity-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10)
```

#### Step 2: Create the task file

Write to `.vscode/lynvo/tasks/{taskId}.json`:

```json
{
  "id": "task-m5xk2abc-d7f3g9h1",
  "title": "Implement user authentication",
  "description": "Add login/signup flow with GitHub OAuth.\n\n- [ ] Create login page\n- [ ] Add OAuth callback\n- [ ] Store session token",
  "status": "todo",
  "createdBy": "id-{identityId}",
  "lastModifiedBy": "id-{identityId}",
  "createdAt": 1716300000000,
  "updatedAt": 1716300000000,
  "position": 1716300000000,
  "labelIds": ["feat"],
  "priority": "important",
  "dueDate": 1716904800000,
  "codeReference": {
    "filePath": "src/auth/login.ts",
    "lineStart": 42,
    "lineEnd": 58
  },
  "checklist": [
    {
      "id": "check-m5xk2def-a1b2c3d4",
      "text": "Create login page",
      "done": false,
      "createdAt": 1716300000000,
      "updatedAt": 1716300000000
    }
  ],
  "relations": []
}
```

#### Step 3: Create the activity entry

Write to `.vscode/lynvo/activity/{activityId}.json`:

```json
{
  "id": "activity-m5xk2ghi-e5f6g7h8",
  "type": "task_created",
  "message": "Created \"Implement user authentication\"",
  "actor": "id-m5xk2stu-r1s2t3u4",
  "createdAt": 1716300000000,
  "taskId": "task-m5xk2abc-d7f3g9h1"
}
```

#### Step 4: Mark sync pending

After every direct JSON mutation, update `.vscode/lynvo/metadata/sync.json` while preserving any existing `lastSyncAt` and `lastRemoteCommit` values:

```json
{
  "branch": "lynvo-sync",
  "status": "pending",
  "pendingChanges": true,
  "lastSyncAt": null,
  "lastRemoteCommit": null,
  "message": "Local changes pending sync",
  "updatedAt": 1716300000000
}
```

### Direct JSON Operation Recipes

When VS Code commands are unavailable, follow these recipes exactly. Always read the current board files first, preserve unrelated fields, write an activity entry for every meaningful mutation, and mark sync pending afterward.

| Operation | Required direct edits |
|---|---|
| Move task | Update `tasks/{taskId}.json`: set `status` to an existing column id, update `position` if reordering, set `updatedAt`, set `lastModifiedBy`. Add `task_moved` activity with `metadata.from` and `metadata.to`. |
| Reorder tasks | Update each affected task's `position`; update `updatedAt` and activity only for the dragged/primary task. Use numeric positions sorted within the destination column. |
| Edit task | Update `title`, `description`, `labelIds`, `priority`, `dueDate`, `updatedAt`, and `lastModifiedBy`. Add `task_updated` activity. |
| Delete task | Delete `tasks/{taskId}.json`, add `metadata/tombstones.json` entry `task-{taskId}`, remove relations in other tasks that target the deleted task (add one relation-deleted activity per removed relation — `relation_deleted`, `relation_block_deleted`, `relation_blockedby_deleted`, or `relation_duplicates_deleted`), and add a `task_deleted` activity. |
| Add checklist item | Append a `LynvoChecklistItem` to `checklist`, update task timestamps/actor, and add `checklist_added` activity. |
| Update checklist item | Modify only `text` and/or `done`, update item and task timestamps/actor, and add `checklist_updated` activity. |
| Delete checklist item | Remove the checklist item, update task timestamps/actor, and add `checklist_deleted` activity. |
| Add relation | Canonicalize first (schema 3.0.0): `blocks A→B` is stored **on B** as `blocked-by → A`; `blocked-by`/`related`/`duplicates` are stored on the source task as-is. Only store the edge if both tasks exist, they differ, the pair is not already linked in either direction, and the exact canonical edge is not already on the owner. Add the activity by the **stored** type: `relation_blockedby_added` (blocks *or* blocked-by), `relation_added` (related), or `relation_duplicates_added` (duplicates). |
| Delete relation | Remove the stored relation from its **owner** task by relation id (for a derived `blocks` shown on A, the stored edge lives on the target B as `blocked-by → A`, so delete it from B), update task timestamps/actor, and add the matching removed activity by the stored `type`: `relation_blockedby_deleted`, `relation_deleted`, or `relation_duplicates_deleted`. |
| Create column | Reuse an existing case-insensitive column title first. If creating, add a `col-*` entry to `columns.json` with deterministic `position` and add `column_created` activity. |
| Create label | Reuse an existing case-insensitive label name first. If creating, add a `label-*` entry under `board.json.labels` and add `label_created` activity. |
| Resolve conflict | Update the task field only when choosing or synthesizing a new value, set the conflict's `resolved` to `true`, update sync metadata to `conflict` if unresolved conflicts remain or `pending` if all are resolved. Do not invent an activity type for conflict resolution. |

## Promoted TODO ↔ Board Two-Way Binding

When a task is created by promoting an in-code TODO comment (`lynvo.promoteTodo`), its `title`, `description`, **checklist**, and **relations** are **bound** to that comment (located by the unique `codeReference.todoId` marker). The board and the code stay editable in both directions. A chain-link icon next to the task's **Edit/Delete buttons** reflects one of three link states:

| State | Color | Meaning | UI affordance |
|---|---|---|---|
| **Synced** | green | The code comment matches the task's data. | Hover: "Synced with the linked code comment". |
| **Diverged** | orange | The marker is still present but the comment text in code differs from the board. | Click the chain icon → **relink**: copy the code comment back to the board. |
| **Broken** | red | The file was deleted/renamed, or the marker was removed. | Click **Edit** → prompted to **convert to a normal task** (removes the link). Editing is refused until fixed. |

### In-code comment body format

The comment body (the lines after the title line) may contain plain description text, then checklist items, then relations — in that order:

- **Checklist** — `[ ]` unchecked, `[x]` checked.
- **Relations** — `[!]` blocked-by, `[&]` related, `[|]` blocks, `[=]` duplicates. The target is a task, written as `{Title}` (matched case-insensitively); a bare task id or another task's `lynvo-todo-…` marker is also accepted. On promotion each relation line is rewritten to `task-id {Title}` so the link stays reliable after renames. Note: `[|]` (blocks) and `[!]` (blocked-by) denote the **same edge** — `[|] {B}` on task A means "A blocks B" and is stored as `blocked-by → A` **on B**; a task's comment shows its **full** relation set (own stored + derived `blocks`), so one edge can appear in two tasks' comments.
- **Assignee** — `[@]` assigns the task to an identity. Write the identity id (e.g. `id-mui91xuv-khio0nfq`), optionally followed by the cosmetic `"displayName@domain"` (e.g. `id-mui91xuv-khio0nfq "john@acme"`), or just the `"displayName@domain"` pair (matched case-insensitively). The line is **two-way bound** (like checklist and relations): it is rendered in canonical form in the promoted comment and kept in sync on board edits. A task takes **at most one** assignee; a comment with several `[@]` lines is **rejected at promotion** — remove the extras and re-promote. If the identity cannot be resolved, that TODO is **not promoted** — fix the line and re-promote.

Example (block comment):

```
/* TODO : This is the task title lynvo-todo-mts4s2tm-jcq45w8q
* This is a very descriptive description
* that spans on several lines.
* [ ] Checklist item that needs to be completed
* [x] Checklist item that has been completed
* [!] task-mtlcf182-jgtw9fuw {Fix Renderer}
* [&] task-mto3l42t-5jicqd1n {Another Task}
* [@] id-mui91xuv-khio0nfq "john@acme"
*/
```

Both **block** comments (`/* */`, `<!-- -->`, `--[[ ]]`) and **single-line** comments (`//`, `#`, `;`) are supported; single-line comments keep a per-line prefix and are **never** converted to block comments (respecting languages without block syntax, e.g. bash/R/Python).

### Rules

- **Board → Code (primary):** saving a linked task (title, description, checklist, or relations) writes the in-code TODO comment **first**, to the open (possibly unsaved) buffer — it never forces a save. If that write fails, the board is **not** updated, so the user can fix the file and retry.
- **Code → Board (user-controlled):** the board keeps showing the JSON until the user relinks. Divergence is detected on board load/refresh/reveal and via a debounced editor-change event while the board is open. There is **no** background file watcher and **no** implicit file→JSON write.
- **Broken task:** the red indicator is informational only; the convert-to-normal prompt appears **only when the user clicks Edit**. Cancelling leaves the task unchanged.
- **On-delete cleanup:** when a linked task is deleted, dangling in-code relation lines in *other* tasks' promoted comments that point at the deleted task are removed (matched by the leading `task-id` token). This is best-effort — a failing file write never aborts the deletion, and any files that could not be cleaned are surfaced in a single warning. The deleted task's own comment is demoted (marker stripped) rather than removed. Each dangling relation removed is logged as a relation-deleted activity (`relation_deleted` / `relation_block_deleted` / `relation_blockedby_deleted` / `relation_duplicates_deleted`) so the impact of the deletion stays visible in the Activity log.
- **Opt-out:** the setting `lynvo.enableInCodeEditing` (default `true`) gates all board → code propagation. When disabled, editing a linked task updates the board only and leaves the code comment untouched.

### Agent notes

- When a task has a `codeReference.todoId`, treat the **title** as the comment's first line (minus the marker) and the **description** as the comment body (before any `[ ]`/`[x]`/relation lines), and keep them in sync with the code.
- Do **not** hand-edit the marker token (`lynvo-todo-…`); it is what binds the task to its comment.
- To drop the link without deleting the task, use "Remove In-Code" (removes the whole TODO comment, keeps the task on the board) or convert a broken task to a normal task.

## Markdown Description Format

Task descriptions support rich markdown rendered by the webview:

````markdown
- [ ] Unchecked checklist item
- [x] Completed checklist item

- Bullet list item

> Blockquote for notes or context

`inline code` for technical references

```typescript
code blocks with language hint
```

[Link text](https://example.com) for external links
````

**Security notes:**
- Links are sanitized: only `http:`, `https:`, `mailto:`, and `#` anchors allowed
- Code blocks are rendered in `<pre><code>` without execution

## Priority Guidelines

Since schema 3.1.0 the vocabulary is `urgent` > `important` > `normal` > `optional`. The legacy 3.0.0 values `high`/`medium`/`low` are still readable: they are synonyms of `important`/`normal`/`optional` (the board is normalized on load, and the UI always renders the 3.1.0 display names). Use the new vocabulary for any new or edited data.

| Priority | Color | When to Use |
|---|---|---|
| `urgent` | `#b71c1c` (dark red) | Time-pressing emergencies: production outages, security incidents, release blockers with a hard deadline |
| `important` | `#f85149` (red) | Blocking issues, critical bugs, user-requested features with deadlines (was `high`) |
| `normal` | `#d29922` (yellow) | Standard features, improvements, non-blocking bugs (was `medium`; the default) |
| `optional` | `#3fb950` (green) | Nice-to-have features, refactoring, documentation (was `low`) |

## Task Relations

| Type | Meaning | Stored as |
|---|---|---|
| `blocks` | This task prevents the target task from being done | **derived** — stored on the target as `blocked-by` |
| `blocked-by` | This task cannot proceed until the target task is done | stored on this task as `blocked-by` |
| `related` | This task is connected to the target task (general association) | stored on this task as `related` |
| `duplicates` | This task is a duplicate of the target task | stored on this task as `duplicates` |

### Canonical storage model (schema 3.0.0)

`blocks` and `blocked-by` are two views of the **same edge**: "A blocks B" ⟺ "B is blocked-by A". To avoid storing the edge twice, **only `blocked-by` is persisted** — on the *blocked* task, pointing at the *blocker*.

- **`blocked-by`** is the single stored form: the blocked task lists its blockers.
- **`blocks`** is **derived** and never stored: a task's `blocks` list is every task whose stored `blocked-by` points back at it.
- **`related`** and **`duplicates`** are stored as-is on the source task (they have no reciprocal form).
- The UI still offers all four types. Adding `blocks A→B` writes `blocked-by B→A` **on B**; adding `blocked-by A→B` writes `blocked-by A→B` on A; `related`/`duplicates` write on the source. A relation is a **no-op** when the pair is already linked in either direction.
- In-code comments render each task's **full** relation set (own stored + derived `blocks`), so a `blocks`/`blocked-by` edge shows on **both** tasks' comments (`[!]` on the blocked task, `[|]` on the blocker).

### Dependency Inference for Agents

Before creating a task, scan existing tasks for matching titles, shared code references, parent planning tasks, prerequisites, blockers, and duplicated scope. Add relations proactively when they improve navigation or execution order.

- Use `blocked-by` from the dependent task to the prerequisite task (this is the **stored** form).
- `blocks` is the same edge seen from the other side; expressing it as `blocks A→B` is normalized to `blocked-by B→A` on B. Do **not** store both directions — one edge is enough and avoids duplicated data.
- Use `related` for shared context without ordering, including tasks from the same plan or touching the same subsystem.
- Use `duplicates` for near-identical work; prefer updating the existing task instead of creating a duplicate when possible.
- Never relate a task to itself, and never add the same `targetTaskId` + `type` twice on one source task.

## Due Date States

The webview calculates due date states for display:
- **`none`**: No dueDate set
- **`future`**: Due date is more than 3 days away
- **`soon`**: Due date is within the next 3 days
- **`overdue`**: Task card display marks any past dueDate as overdue. Insights metrics exclude tasks in done-like columns from the overdue count.

## Column and Label Stewardship

Agents should keep the board taxonomy useful without creating noisy one-off structure.

### Columns

- Reuse an existing column first, comparing titles case-insensitively and ignoring punctuation differences.
- Create a column only for a real workflow state that will hold multiple tasks or materially improves visibility, such as `Backlog`, `Blocked`, `Review`, or `QA`.
- Place new columns deterministically: `Backlog` before `To Do`; `Blocked` after `To Do`; `Review` or `QA` before done-like columns; otherwise append after the current rightmost non-done column.
- Use clear, workflow-state names. Do not create columns for labels, individual features, people, or temporary notes.
- Do not delete columns autonomously. The extension's `deleteColumn` behavior deletes every task currently in that column.

### Labels

- Reuse existing labels case-insensitively before creating a new label.
- Prefer stable category labels: `bug`, `feat`, `docs`, `test`, `refactor`, `ci`, `security`, `perf`, `ux`, `infra`, and `chore`.
- Create custom labels only when at least two tasks share the category or the user explicitly asks for that category.
- Keep labels noun-like and short. Do not encode status, priority, due date, or assignee as a label.
- Choose readable, stable hex colors. Reuse the nearest existing category color when unsure.

## Sync System

### How Sync Works

1. **Shadow branch pattern**: All sync happens on a dedicated Git branch `lynvo-sync`
2. **Temporary worktree**: A temporary Git worktree is created in the OS temp directory (`/tmp/lynvo-sync-*` on Linux, `/var/folders/...` on macOS) for merge operations
3. **Isolation**: The `.vscode/lynvo/` folder is excluded from the active worktree via `.git/info/exclude`
4. **Merge strategy**: Local and remote boards are merged per task; the task with newer `updatedAt` wins entirely. When the local task wins over an existing remote task with a different timestamp, differing fields are recorded as conflict entries instead of being auto-resolved.
5. **Conflict detection**: Conflict records are created for differing task fields only in the local-wins path. Remote-newer tasks can win silently.
6. **Tombstone handling**: Deleted entities are tracked to prevent resurrection during merges
7. **Push retry**: Push is attempted twice with different ref specs before failing
8. **Cleanup**: Temporary worktree is removed after sync completes

### Sync States

| Status | Meaning |
|---|---|
| `idle` | No sync activity |
| `pending` | Local changes waiting to be synced |
| `syncing` | Sync in progress |
| `synced` | Successfully synced, no conflicts |
| `offline` | Remote unreachable, changes saved locally |
| `failed` | Sync error (not network-related) |
| `conflict` | Sync completed but unresolved conflicts exist |

### Sync Triggers

- **Automatic**: Every 120 seconds via background interval
- **After changes**: 15-second debounce after any task/column/label mutation
- **Manual**: `lynvo.syncBoard` command

### Conflict Resolution

When conflicts are detected:
1. They are stored in `metadata/conflicts.json`
2. The user is prompted to open the Conflict Center
3. Each conflict can be resolved as `"local"` (keep local value) or `"remote"` (accept remote value)
4. When resolving as `"remote"`, the task field is updated to the remote value

### Autonomous Conflict Resolution for Agents

Agents may resolve conflicts directly when the user has asked for autonomous task management or when a conflict blocks progress. Resolve only unresolved `entityType: "task"` conflicts with supported fields (`title`, `description`, `status`, `priority`, `dueDate`). Leave unknown conflict shapes untouched.

Resolution procedure:

1. Read `metadata/conflicts.json`, `columns.json`, and the affected task file.
2. For each unresolved conflict, choose a value using the field policy below.
3. Apply the chosen value to the task only when it differs from the current task value.
4. Set `conflict.resolved = true`.
5. Update the task's `updatedAt` and `lastModifiedBy` if the task field changed.
6. Update `metadata/sync.json`: use `status: "conflict"` while unresolved conflicts remain, otherwise `status: "pending"` with `pendingChanges: true`.

Field policy:

| Field | Autonomous resolution rule |
|---|---|
| `title` | Prefer the non-empty, non-placeholder, more specific title. If both are useful, choose the clearer title that mentions the concrete subsystem or action. |
| `description` | Prefer the value that is a strict superset. If both contain unique information, synthesize both with headings `Local notes` and `Remote notes`, preserving all non-duplicate content. |
| `status` | Choose the furthest valid workflow stage by column position, preferring done-like columns when one side is done-like. If the chosen status does not exist, use the other valid status; if neither exists, use the leftmost column. |
| `priority` | Choose the higher urgency using `urgent > important > normal > optional` (the legacy `high`/`medium`/`low` values read as `important`/`normal`/`optional`). If one value is invalid, use the valid value; if both are invalid, use `normal`. |
| `dueDate` | Choose the earlier non-null numeric due date. If one side is null or invalid, use the valid date; if both are null or invalid, clear `dueDate`. |

General rule: non-empty beats empty when the field policy does not decide. Do not invent unsupported fields, unsupported conflict types, or a new activity type for conflict resolution.

## Presence System

- Presence is tracked in `users.json` as `Record<identityId, lastSeenAt>` (Unix ms); the identity record in `identities.json` carries the display name
- A user is considered "active" if `lastSeenAt` is within the last 5 minutes
- Presence is updated via `updateUserPresence()` on extension activation and every 120 seconds
- Presence is only recorded when a current identity is set; without one, nothing is marked as present

## Activity Feed

- Activity entries are stored as individual files in `activity/`
- Maximum 500 entries are kept (oldest are pruned on save)
- Entries are sorted by `createdAt` descending for display
- `actor` stores an identity ID (`identities.json`); missing ID means anonymous
- Filterable by activity type and actor (identity display name) in the UI

## Webview Views

The extension provides 10 panels accessible via the toolbar tabs (which ones are shown is controlled by the `lynvo.visiblePanels` setting):

| Panel | Purpose |
|---|---|
| `board` | Kanban board with drag-and-drop, inline editing, checklists, relations |
| `table` | Spreadsheet-like task overview, with a status filter and a pinned "Add Task" row |
| `map` | Draggable node graph of tasks and relations, with a task-card column for the selected task |
| `calendar` | Day-grid calendar of task due dates, with a task list for the selected day or day range |
| `eisenhower` | 2x2 priority quadrant (Eisenhower matrix), with a task list for the selected priority |
| `activity` | Chronological feed of all board changes |
| `conflicts` | Sync conflict resolution UI with diff view |
| `insights` | Project metrics (total, completed, rate, overdue, stale, in-progress) |
| `labels` | Label creation and deletion manager |
| `identities` | Identities and domains management, skills, and the active-identity selection |

### Board View Features
- Drag-and-drop tasks between columns
- Inline task editing (title, description, labels, priority, due date)
- Checklist management (add, toggle, edit, delete items)
- Task relations management (add/remove relations with type selector)
- Column management (add, edit, reorder, delete)
- **Filter row layout**: the search / label / priority filters (and the Board's Add-column button) are integrated at the top of the panel rather than the top bar, so the panel background is uniform under the filters — like the Map, Calendar and Eisenhower panels. The single shared separator between the top bar and every panel is the toolbar's bottom border. The task filters are shared **reusable components** (`FilterSearch`, `FilterLabels`, `FilterPriorities`, `FilterStatuses`, `FilterReset`) defined at module scope (stable identity, so the search input keeps focus across re-renders)
- Search, and filter by priority or by label — the label filter also offers two special options: **My Skills** (tasks labelled with at least one of the active identity's skills; an All-Trade identity matches every task) and **None** (tasks carrying no label, free to be taken by anyone)
- **Make it mine** (pickaxe) button on the task card header: assigns the task to the currently active identity; greyed out when no identity is active or the task is already assigned
- The search field has a `×` to clear the search terms; the filters bar (Board, Calendar, Eisenhower) has a **Reset filters** `×` button that clears all task filters (search, label, priority, status)
- The Identities panel documents the `#skill:Label` search syntax under its description, above the search bar
- Task card shows: title, priority badge, labels, checklist progress, due date indicator, code reference indicator
- Due dates and timestamps are formatted per the `lynvo.dateFormat` setting: `auto` (follow the system locale) or a fixed format (`yyyy/mm/dd`, `dd/mm/yyyy`, `mm/dd/yyyy`)
- **Workflow state buttons** on every task card (all card views): three fixed buttons in the order Backlog / Progress / Complete. The task's current state is greyed out and underlined (the "cursor"); clicking another state moves the task to that state's first matching column — "first" means the leftmost matching column on the board, which is the move target (states are derived from the `lynvo.columnsOfCompletions` / `lynvo.columnsOfProgression` settings); a state with no matching column is disabled

### Table View Features
- Spreadsheet-style rows for all task fields; the filter row (search, label, priority, and a **Statuses**/column filter) is integrated at the top of the panel (not the top bar) — the panel background is uniform under the filters, like the other panels
- **Parametrized column widths**: every column width (header, data rows, and the pinned Add Task row) comes from a single `colWidths` source of truth inside `renderTableView`, so a column is resized in one place and the header/rows/add-row all stay aligned
- **Sortable column headers**: clicking a header (Task, Status, Priority, Due, Assignee, Checklist, Relations, Updated) sorts by that column; clicking it again toggles ascending/descending (an arrow marks the active column). Names sort alphabetically, priority by its rank order, checklist/relation counts numerically, and due/updated by date — tasks with no due date always sort to the end, and **unassigned** tasks always sort to the end (the **Assignee** column sorts by the identity's `displayName@sourceId` label). Default sort is by Task (title). The **in-code** column is not sortable
- **Task column**: the title is truncated with an ellipsis (hovering shows the full title); the description wraps and is capped to a few lines (the rest stays **scrollable**); when empty it shows an italic **`NA`** (Non-Attributed); a **Pen** button (to the right) opens in-place editing of **both** the title (an input) and the description (a textarea) — the Pen turns into a `×` to cancel, and **Enter** saves (commits via `editTask`, sending the other fields unchanged). The **in-code** column right after it holds a link button that opens the task's linked promoted task in your code (shown only when the task has a code reference)
- **Status** column offers a **dropdown** to select the desired value (change via `updateTaskStatus`).
- **Priority** column offers a **dropdown** to select the desired value (change via `setTaskPriority`).
- **Due** column: clicking the date (with a small **calendar icon**) opens an inline date picker; it commits on blur or Enter (`setTaskDueDate`). It is capped to about the width of a date (~10 characters)
- **Assignee** column (new): a dropdown that always offers the **active identity first**, then the others (each shown as `displayName@sourceId`), plus an **Unassigned** option — selecting one assigns the task (`assignTask`), and **Unassigned** clears it
- **Fixed row height**: every data row is a fixed ~4-entries tall (it does not grow with content); the **Checklist** and **Relations** cells are editable in place (see below) and scroll beyond the first few entries
- **Checklist in-place editing**: each entry is a real **checkbox** (toggles done via `updateChecklistItem`) + its text + a `×` to delete it (`deleteChecklistItem`); a sticky input + `+` at the bottom of the cell adds a new item (`addChecklistItem`) — Enter or `+` commits. The inline `×` and `+` buttons share a compact fixed width so they line up column-wise, and every inline `×` turns red on hover (like the Board's task edit form)
- **Relations in-place editing**: each entry is a **type dropdown** + a **target-task dropdown** (both always editable in place — no Pen) + a `×` to delete the relation; a sticky type+task dropdown + `+` adds a new relation. The type options include **Blocks** alongside **Blocked by** (both edges of the pair are creatable — `blocks` is canonicalized to the target's `blocked-by`). Changing the type or the target commits in place via the **`updateTaskRelation`** command (no delete+add round-trip), using the relation's canonical owner + id; the extension rewrites the linked code comments on the owner and on both the old and the new target before committing. **Derived** relations (e.g. `blocks` seen from the opposite end) are shown read-only and rendered as a **clickable anchor** (link-colored target title, underline on hover) that smooth-scrolls to the referenced task's row and flashes it briefly — the jump is a no-op when that row is filtered out of the view. They can also only be deleted. An empty relation list shows an italic **`NA`**. The add-relation target dropdown **excludes tasks already linked** to this task (any relation, either direction — a pair carries at most one stored edge, same rule as the Map panel's impossible-match)
- **Delete column** at the right end: a per-row trash-can button deletes the task; its header cell is empty, and the Add Task row's `+` button sits in that same column so it stays lined up
- A pinned **Add Task** row as the last (sticky) table row, so its inputs line up with the columns: title, status (no "first column" placeholder — it defaults to the first/leftmost column), priority, a **Due** cell that is a plain **date input** (always visible, matching the column width), and an **Assignee** dropdown (the active identity first, plus **Unassigned**); the `+` button submits and only the title clears after each add (the chosen due date **and assignee** are kept for quick repeat adds)
- **Column visibility toggles**: a right-aligned group of tick buttons on the filter row shows/hides a column across the header, the data rows and the Add Task row; the group wraps under the filters when the window shrinks (the state is webview-local and does not persist). The **Title**, **In-code** and **Delete** columns are essential and have **no toggle**

### Map View Features
- Split layout (~70/30): the node graph on the left, a task column on the right; the column stretches to the full height of the map (the filter row and the zoom/hint row both live on the map side, so the column is a full-height sibling)
- **Filters** on the map side: search, label, priority, and status (shared state with the other panels) + Reset; the zoom controls (−/+/1:1), the **Tidy up** button (broom) and a short interaction hint sit **below** the map
- Draggable **pill** nodes (a status-color dot + the task **Title** + the **Status**/column name; priority is shown by the border thickness/color) with zoom/pan — zoom focuses on the **center** of the map and is **proportional to the wheel delta** (Ctrl/Cmd + wheel or +, −, 0); zoom changes **animate** (scale and pan glide together on the same 120ms curve, so the anchored center stays fixed and the map does not shake), while a background pan always tracks the pointer 1:1; relation lines are colored by type and each stored edge is drawn **exactly once** (deduped by canonical edge key, so breaking an edge or filtering out an endpoint never leaves a lingering line)
- **Tidy layout**: untouched nodes are placed by a tidy, overlap-free layout (one vertical swim lane per Board column, tasks stacked in board order, lanes spread evenly) — **Tidy up** re-applies that layout to every node
- **Column header**: on the left, the three operation-mode buttons as icons in alphabetical order — **Add BlockedBy** `!`, **Add Duplicate** `=`, **Add Related** `&` (the active one is highlighted — this is the mode a Ctrl/Cmd+click uses; the word labels remain as tooltips); on the right, Add task (the Create Task form temporarily replaces the column; the new task lands in the first backlog column) and Switch task view (Eye, shared preference)
- **Interaction**: a plain click selects a node; **Ctrl+click** (macOS: **Cmd+click**) a second node connects it to the already-selected node using the pre-selected mode (the selection is kept, so several connections can be made in a row); the **Spacebar** cycles the operation mode in the same `!`, `=`, `&` order; **Esc** or **clicking the empty background** deselects the current node. These shortcuts work **anywhere** while the Map panel is open (window-level), except inside text-entry fields where the keys must be typed normally
- **Impossible match**: a node already linked to the selected task (any relation, either direction) cannot receive a new connection — hovering it shows a **not-allowed cursor** and a hint, and the Ctrl/Cmd+click is a no-op
- **Filter-aware selection**: if the applied filters (or a deletion) remove the currently selected task from the visible set, the selection is dropped automatically — the user can only connect nodes that are visible
- **Empty-column hint**: when no task is selected, a hint below the selection message reads "You can add a task with the Plus button."
- Selecting a node renders the task as a **Task Card** in the column, with its relations listed below — each relation row has its own **Break connection** button to remove just that edge. `related` and `duplicates` edges are symmetric: they appear (and can be broken) from **both** endpoints, like the reciprocal `blocks`/`blocked-by` pair

### Calendar View Features
- Split layout (~70/30): a 7-column day grid (34 day cells) on the left, a scrollable task list for the selection on the right
- **Filters on the first row** (like the other panels)
- The month picker sits at the **bottom** of the calendar column, flanked by `‹` / `›` buttons that step to the previous / next month (clamped to the picker's ±12-month range), sharing that single bottom row with the drag-and-drop hint (two sub-sections) — like the Map panel's zoom + legend row.
- Day cells show only numbers, with a centered count badge when (filtered) tasks are due that day
- **Tray cell** (cell #0, top-left): hosts every task without a due date; dropping a task card on it clears that due date (`duedate_deleted`)
- **Selection**: click a day to select it; Shift+click another day to select the inclusive range — the task list then shows every task due within the selection
- **Horizontal swipe** (trackpad gesture) steps the month (swipe left = next month); it is ignored while the panel is actually scrollable horizontally, during a pinch-zoom, or for vertical gestures
- **Empty-column hint**: when the task list is empty, a hint below the no-tasks message reads "You can add a task with the Plus button."
- **Filters**: search, label, and priority filters are shared with the Board panel; the status (column) filter is calendar-only; day-cell badges reflect the filtered counts, not the absolute ones
- **Drag-and-drop**: dropping a task card on a day cell sets its due date to that day (`duedate_updated`); works while search/filters are active
- **Overdue nudge**: when the selection reaches into the past, a banner offers to clear the past-due tasks' due dates so they move into the Tray
- **Add task**: the due date is prefilled with the selected day; the new task lands in the first backlog column (neither a progression nor a completion column)
- **Broom** (remove all): deletes every task of the selection — or of the Tray when cell #0 is selected — with a confirmation prompt
- Task cards render exactly as on the Board (collapsed / normal / full, cycled by the shared Eye button; the preference persists per user)

### Eisenhower View Features
- Split layout (~70/30): a 2x2 priority quadrant on the left, a scrollable task list for the selected priority on the right
- Each quadrant cell shows the priority name (colored) and a centered count badge with the (filtered) task count at that priority; the selected cell is outlined
- **Filters**: search, label, and status (column) filters are shared with the Board and Calendar panels; the quadrant is the priority selector, so there is no priority dropdown here; cell badges reflect the filtered counts, not the absolute ones
- **Add task**: the priority is prefilled with the selected quadrant; the new task lands in the first backlog column (neither a progression nor a completion column)
- **Drag-and-drop**: dropping a task card on a quadrant cell sets its priority to that cell's priority (`priority_updated`); a hint row at the bottom of the quadrant column reminds that tasks can be dragged between cells and the Tasks View column
- **Empty-column hint**: when the task list is empty, a hint below the no-tasks message reads "You can add a task with the Plus button."
- **Broom** (remove all): deletes every task at the selected priority — across all columns — with a confirmation prompt
- Task cards render exactly as on the Board (collapsed / normal / full, cycled by the shared Eye button; the preference persists per user)

## VS Code Commands Reference

The **activity bar menu** order mirrors the panel selector: New Task, Promote In-Code, Open Board, Open Table, Open Map, Open Calendar, Open Eisenhower, Open Activity, Open Conflicts, Open Insights, Manage Labels, Manage Identities, Create Identity, Set Identity, Sync Team Board, Install Agent Skills, Switch Language, Show Settings.

| Command | Title | Context |
|---|---|---|
| `lynvo.openIdentities` | Lynvo: Manage Identities | Activity bar menu, Command Palette |
| `lynvo.createIdentity` | Lynvo: Create Identity | Activity bar menu, Command Palette |
| `lynvo.setIdentity` | Lynvo: Set Identity | Activity bar menu, Command Palette |
| `lynvo.openBoard` | Lynvo: Open Project Board | Activity bar menu, Command Palette |
| `lynvo.openInsights` | Lynvo: Open Insights View | Activity bar menu, Command Palette |
| `lynvo.openTable` | Lynvo: Open Table View | Activity bar menu, Command Palette |
| `lynvo.openMap` | Lynvo: Open Map View | Activity bar menu, Command Palette |
| `lynvo.openCalendar` | Lynvo: Open Calendar View | Activity bar menu, Command Palette |
| `lynvo.openEisenhower` | Lynvo: Open Eisenhower | Activity bar menu, Command Palette |
| `lynvo.openActivity` | Lynvo: Open Activity Feed | Activity bar menu, Command Palette |
| `lynvo.openConflicts` | Lynvo: Open Conflict Center | Activity bar menu, Command Palette |
| `lynvo.openLabels` | Lynvo: Open Labels Manager | Activity bar menu, Command Palette |
| `lynvo.quickCreateTask` | Lynvo: Quick Create Task | Activity bar menu, Command Palette |
| `lynvo.promoteTodo` | Lynvo: Promote In-Code | Editor context menu (right-click on a TODO selection) |
| `lynvo.syncBoard` | Lynvo: Sync Team Board | Activity bar menu, Command Palette |
| `lynvo.installSkills` | Lynvo: Install Agent Skills | Activity bar menu, Command Palette |

## Webview Message Protocol

### Outbound Messages (webview → extension)

| Command | Payload |
|---|---|
| `requestData` | `{}` |
| `syncBoard` | `{}` |
| `updateTaskStatus` | `{ taskId, newStatus }` |
| `reorderTasks` | `{ updates: [{ id, status, position, isDraggedTask? }] }` |
| `createTask` | `{ title, description, targetColId, labelIds, priority, dueDate?, codeReference? }` |
| `editTask` | `{ taskId, title, description, labelIds, priority, dueDate? }` |
| `deleteTask` | `{ taskId }` |
| `setTaskDueDate` | `{ taskId, dueDate? }` — `dueDate` omitted/undefined clears it (Tray cell drop) |
| `clearDayTasks` | `{ day, dayEnd? }` — `day` 0 = Tray cell (no-due-date tasks); `dayEnd` = inclusive range end (Shift+click selection) |
| `clearDayDueDates` | `{ day, dayEnd? }` — clears only the past-due tasks of the selection (overdue nudge) |
| `clearPriorityTasks` | `{ priority }` — deletes every task at the given priority (Eisenhower Broom) |
| `setTaskPriority` | `{ taskId, priority }` — sets a task's priority (Eisenhower quadrant drop) |
| `addChecklistItem` | `{ taskId, text }` |
| `updateChecklistItem` | `{ taskId, itemId, text?, done? }` |
| `deleteChecklistItem` | `{ taskId, itemId }` |
| `addTaskRelation` | `{ taskId, targetTaskId, relationType }` |
| `deleteTaskRelation` | `{ taskId, relationId }` |
| `updateTaskRelation` | `{ ownerId, taskId, relationId, newType?, newTargetTaskId? }` — in-place type/target edit (Table panel) |
| `createColumn` | `{ title, color }` |
| `editColumn` | `{ colId, title, color }` |
| `deleteColumn` | `{ colId }` |
| `reorderColumns` | `{ updates: [{ id, position }] }` |
| `createLabel` | `{ name, color }` |
| `deleteLabel` | `{ labelId }` |
| `resolveConflict` | `{ conflictId, resolution: "local" | "remote" }` |
| `openCode` | `{ filePath, lineStart, lineEnd }` |

### Inbound Messages (extension → webview)

| Command | Payload |
|---|---|
| `loadData` | `{ data: LynvoBoard | null }` |
| `switchView` | `{ view: "board" | "table" | "calendar" | "eisenhower" | "activity" | "conflicts" | "insights" | "labels" | "identities" }` |

## File Watcher

The extension watches `**/.vscode/lynvo/**/*.json` for changes and refreshes the webview automatically. This means any direct file edits will be picked up within ~250ms.

## Data Integrity Features

- **Atomic writes**: Files are written to a temp file first, then renamed
- **Corrupt backup**: If JSON parsing fails, the corrupt file is backed up with `.corrupt-{timestamp}` suffix
- **Board integrity check**: On load, missing fields are filled with defaults, orphaned tasks are reassigned to valid columns
- **Write queue**: Mutations are serialized through a promise queue to prevent race conditions
- **Activity pruning**: Only the 500 most recent activity entries are kept
- **Orphaned file cleanup**: On save, files that don't correspond to in-memory entities are deleted

## Legacy Migration

Projects with the old `.vscode/lynvo.json` single-file format are automatically migrated:
1. The legacy file is read and parsed
2. Data is split into the modular structure
3. The modular files are written
4. The legacy file is left intact (not deleted)

## Autonomous Task Workflow for AI Agents

When working on a project with Lynvo, follow this complete workflow:

### Phase 1: Planning — Create a Parent Task with Checklist

Before starting any multi-step work, create a planning task:

```json
{
  "id": "task-{id}",
  "title": "Plan: <feature or fix name>",
  "description": "Autonomous plan generated by AI agent.\n\nEach checklist item represents a step. Items are marked [x] when completed.",
  "status": "in-progress",
  "createdBy": "id-{identityId}",
  "lastModifiedBy": "id-{identityId}",
  "createdAt": <now>,
  "updatedAt": <now>,
  "position": <now>,
  "priority": "normal",
  "checklist": [
    { "id": "check-{id}", "text": "Analyze existing codebase and dependencies", "done": false, "createdAt": <now>, "updatedAt": <now> },
    { "id": "check-{id}", "text": "Design the implementation approach", "done": false, "createdAt": <now>, "updatedAt": <now> },
    { "id": "check-{id}", "text": "Implement core logic", "done": false, "createdAt": <now>, "updatedAt": <now> },
    { "id": "check-{id}", "text": "Add tests", "done": false, "createdAt": <now>, "updatedAt": <now> },
    { "id": "check-{id}", "text": "Verify and clean up", "done": false, "createdAt": <now>, "updatedAt": <now> }
  ],
  "relations": []
}
```

Also create the matching activity:
```json
{
  "id": "activity-{id}",
  "type": "task_created",
  "message": "Created \"Plan: <feature or fix name>\"",
  "actor": "id-<identityId>",
  "createdAt": <now>,
  "taskId": "task-{id}"
}
```

### Phase 2: Execution — Update Progress in Real Time

As you complete each step:

1. **Read the planning task** from `.vscode/lynvo/tasks/{taskId}.json`
2. **Find the relevant checklist item** by matching the `text` field
3. **Update it**: set `done: true` and `updatedAt: <now>`
4. **Update the task**: set `updatedAt: <now>` and `lastModifiedBy`
5. **Write the updated task file** back
6. **Create an activity entry** of type `checklist_updated`:

```json
{
  "id": "activity-{id}",
  "type": "checklist_updated",
  "message": "Completed checklist item in \"Plan: <feature or fix name>\"",
  "actor": "id-<identityId>",
  "createdAt": <now>,
  "taskId": "task-{id}"
}
```

### Phase 3: Create Implementation Tasks

For each substantial piece of work identified during planning:

```json
{
  "id": "task-{id}",
  "title": "Implement <specific feature>",
  "description": "Detailed description of what this task covers.\n\n- Context about the change\n- Technical approach\n- Any relevant notes",
  "status": "todo",
  "createdBy": "id-{identityId}",
  "lastModifiedBy": "id-{identityId}",
  "createdAt": <now>,
  "updatedAt": <now>,
  "position": <now>,
  "priority": "important",
  "labelIds": ["feat"],
  "relations": [
    {
      "id": "rel-{id}",
      "type": "related",
      "targetTaskId": "task-{planning-task-id}",
      "createdAt": <now>
    }
  ],
  "checklist": []
}
```

When the implementation task starts:
- Change status to `"in-progress"`
- Create `task_moved` activity

When the implementation task completes:
- Change status to `"done"`
- Create `task_moved` activity

### Phase 4: Completion — Finalize Everything

1. Move all implementation tasks to `"done"` status
2. Create `task_moved` activity entries for each
3. Mark all checklist items in the planning task as done
4. Move the planning task to `"done"` status
5. Optionally trigger sync via `lynvo.syncBoard` command

## Best Practices for Agents

1. **Always create a planning task first** with a checklist of all steps you plan to execute
2. **Update checklist items as you work** — this gives the user real-time visibility on the board
3. **Use descriptive titles** — they appear on the board cards and in the activity feed
4. **Include code references** when creating tasks from code analysis (use `codeReference` with relative file paths and 1-based line numbers)
5. **Use relations** to document dependencies between tasks (`blocks`, `blocked-by`, `related`, `duplicates`) after scanning existing tasks for prerequisites, duplicates, and shared code references
6. **Set due dates** when there are time constraints (convert dates to Unix timestamps in milliseconds)
7. **Apply labels** to categorize work (`bug`, `feat`, or reusable custom labels); create new labels only for stable categories
8. **Create activity entries** for every meaningful change so the Activity Feed stays accurate
9. **Move tasks to `done`** only when the work is fully complete and verified
10. **Trigger sync** after significant changes if working in a team environment
11. **Use the write queue pattern** — if making multiple mutations, serialize them to avoid race conditions
12. **Always update `updatedAt`** and `lastModifiedBy` on every task mutation
13. **When deleting**, always create a tombstone entry to prevent the entity from reappearing after sync
14. **Use the `openCode` message** to navigate the user to code references from the board
15. **Mark sync pending** after every direct JSON mutation by updating `metadata/sync.json`
16. **Resolve conflicts deterministically** when autonomous operation is requested and the supported field policy can choose a safe value

## Important Operational Notes

### `openCode` Security
The `openCode` message validates file paths: must be relative (no `..`, no absolute paths, no drive letters). Only workspace-relative paths are accepted.

### `deleteColumn` Side Effect
Deleting a column also deletes **all tasks** that were in that column. Use with caution.

### Sync Merge Behavior
During sync, the entire task with the newer `updatedAt` wins, not individual fields. Conflict entries are created for supported differing fields when a local task wins over an existing remote task with a different timestamp. A remote-newer task can win without creating a conflict record.

### `settings.json`
The extension writes `settings.json` as an empty object `{}` on every save. Do not store custom data there.

## Quick Reference: File Operations

| Operation | Files Affected | Activity Type |
|---|---|---|
| Read board | `board.json`, `columns.json`, `tasks/*.json`, `activity/*.json`, `metadata/*.json`, `users.json` | — |
| Create task | Write `tasks/{taskId}.json` + `activity/{activityId}.json` | `task_created` |
| Update task | Modify `tasks/{taskId}.json` + write `activity/{activityId}.json` | `task_updated` |
| Move task | Modify `status` in `tasks/{taskId}.json` + write activity | `task_moved` |
| Set due date | Modify `dueDate` in `tasks/{taskId}.json` + write activity | `duedate_updated` |
| Clear due date | Remove `dueDate` from `tasks/{taskId}.json` + write activity | `duedate_deleted` |
| Set priority | Modify `priority` in `tasks/{taskId}.json` + write activity | `priority_updated` |
| Delete task | Remove `tasks/{taskId}.json` + update `metadata/tombstones.json` + write activity | `task_deleted` |
| Add checklist | Modify `tasks/{taskId}.json` + write activity | `checklist_added` |
| Toggle checklist | Modify `tasks/{taskId}.json` + write activity | `checklist_updated` |
| Add relation | Modify `tasks/{taskId}.json` + write activity | `relation_added` / `relation_block_added` / `relation_blockedby_added` / `relation_duplicates_added` |
| Create column | Modify `columns.json` + write activity | `column_created` |
| Create label | Modify `board.json` labels + write activity | `label_created` |
| Resolve conflict | Modify `tasks/{taskId}.json` + update `metadata/conflicts.json` | — |
| Mark sync pending | Modify `metadata/sync.json` | — |
