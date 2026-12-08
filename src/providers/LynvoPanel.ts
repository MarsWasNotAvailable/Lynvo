import * as vscode from "vscode";
import { DataManager } from "./DataManager";
import { GitService } from "./GitService";
import { AuthProvider, isRemoteSource } from "./AuthProvider";
import { getResolvedLanguage, getWebviewBundle, t } from "../l10n";
import {
  applyRelationPlan,
  canonicalizeRelation,
  findChangedCounterpartIds,
  fullRelationsForTask,
  planRelationChanges,
} from "../relationModel";
import {
  ALL_TRADE_SKILL,
  DEFAULT_PRIORITY,
  isPriority,
  LYNVO_PANELS,
  LYNVO_PANELS_ID,
  LYNVO_PANELS_VISIBLE_FALLBACK,
  LynvoBoard,
  LynvoTask,
  LynvoTaskRelation,
  LynvoTaskRelationType,
  LynvoTaskView,
  normalizePriority,
} from "../types";
import type { LynvoView, Priority } from "../types";
import {
  findMarkerLineIndex,
  formatAssigneeRef,
  isInCodeEditingEnabled,
  readTodoComment,
  removeTodoCommentRelationsFromFile,
  removeDanglingRelationFromFile,
  removeDanglingAssigneeFromFile,
  removeMarkerFromFile,
  removeTodoCommentFromFile,
  replaceTodoComment,
  resolveIdentityRef,
  resolveRelationTarget,
} from "./TodoTracker";
import type { TodoBodyChecklistItem, TodoCommentPayload } from "./TodoTracker";
import { LynvoLog } from "../logging";

/** State of a promoted task's link to its in-code TODO comment. */
type CodeLinkState = "synced" | "diverged" | "broken";

/** Order-insensitive signature of a checklist (done flag + text). */
const checklistSignature = (items: Array<{ text: string; done: boolean }>): string =>
  items
    .map((item) => `${item.done ? "x" : " "}::${item.text.trim()}`)
    .sort()
    .join("|");

/** Order-insensitive signature of relations, keyed by type + target task id. */
const relationSignature = (items: Array<{ type: string; targetId: string }>): string =>
  items.map((item) => `${item.type}::${item.targetId.trim()}`).sort().join("|");

/**
 * For every linked task, read the linked file (live buffer or disk)
 * and classify the link:
 * `synced` (file contents matches the board),
 * `diverged` (marker present but file contents differ),
 * `broken` (file or marker no longer found).
 */
async function computeCodeLinkStates(
  board: LynvoBoard | null,
): Promise<Record<string, CodeLinkState>> {
  const states: Record<string, CodeLinkState> = {};
  if (!board) {return states;}
  const linked = Object.values(board.tasks).filter(
    (task) =>
      task.codeReference?.todoId &&
      task.codeReference?.filePath &&
      isSafeWorkspaceRelativePath(task.codeReference.filePath),
  );
  // In-code editing disabled: the board and the code keep their own data,
  // so we only track that the Lynvo Tracker (marker) is still present.
  if (!isInCodeEditingEnabled()) {
    await Promise.all(
      linked.map(async (task) => {
        const parsed = await readTodoComment(
          task.codeReference!.filePath!,
          task.codeReference!.todoId!,
        );
        states[task.id] = parsed ? "synced" : "broken";
      }),
    );
    return states;
  }
  await Promise.all(
    linked.map(async (task) => {
      const parsed = await readTodoComment(
        task.codeReference!.filePath!,
        task.codeReference!.todoId!,
      );
      if (!parsed) {
        states[task.id] = "broken";
        return;
      }
      const titleMatches = parsed.title === task.title;
      const descriptionMatches = parsed.description === task.description;
      const checklistMatches =
        checklistSignature(parsed.checklist) ===
        checklistSignature(
          (task.checklist || []).map((entry) => ({ text: entry.text, done: entry.done })),
        );
      // Board side:
      // the task's FULL relation set (own stored + derived `blocks` from other tasks' `blocked-by`),
      // matching what is rendered into the in-code comment (schema 3.0.0 canonical model).
      const relationsMatch =
        relationSignature(
          parsed.relations.map((relation) => ({
            type: relation.type,
            targetId: resolveRelationTarget(board, relation.target)?.taskId || relation.target,
          })),
        ) ===
        relationSignature(
          fullRelationsForTask(board, task.id).map((relation) => ({
            type: relation.type,
            targetId: relation.targetTaskId,
          })),
        );
      // Assignee: compare by resolved identity id (not raw string) so that the
      // name-form vs id-form do not produce false divergence.
      const codeAssigneeId =
        parsed.assignee !== undefined
          ? resolveIdentityRef(board, parsed.assignee)?.id
          : undefined;
      const assigneeMatches = codeAssigneeId === (task.assigneeId || undefined);
      states[task.id] =
        titleMatches && descriptionMatches && checklistMatches && relationsMatch && assigneeMatches
          ? "synced"
          : "diverged";
    }),
  );
  return states;
}

type WebviewMessage = {
  command?: string;
  [key: string]: unknown;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const asString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const asStringArray = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((item) => typeof item === "string")
    ? value
    : undefined;

const asNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const asBoolean = (value: unknown): boolean | undefined =>
  typeof value === "boolean" ? value : undefined;

const asRelationType = (value: unknown): LynvoTaskRelationType | undefined =>
  value === "blocks" ||
  value === "blocked-by" ||
  value === "related" ||
  value === "duplicates"
    ? value
    : undefined;

// Coerce the value to a Priority. Normalizes the legacy 3.0.0 synonyms to
// the 3.1.0 vocabulary; anything else falls back to the default priority.
const asPriority = (value: unknown): Priority =>
  typeof value === "string" ? normalizePriority(value) : DEFAULT_PRIORITY;

const asResolution = (value: unknown): "local" | "remote" | undefined =>
  value === "local" || value === "remote" ? value : undefined;

const asCodeReference = (
  value: unknown,
): {
  filePath: string;
  todoId?: string;
  lineStart?: number;
  lineEnd?: number;
} | undefined => {
  if (!isRecord(value)) {
    return undefined;
  }
  const filePath = asString(value.filePath);
  if (!filePath) {
    return undefined;
  }
  const result: {
    filePath: string;
    todoId?: string;
    lineStart?: number;
    lineEnd?: number;
  } = { filePath };
  const todoId = asString(value.todoId);
  if (todoId) {
    result.todoId = todoId;
  }
  const lineStart = asNumber(value.lineStart);
  if (lineStart !== undefined) {
    result.lineStart = lineStart;
  }
  const lineEnd = asNumber(value.lineEnd);
  if (lineEnd !== undefined) {
    result.lineEnd = lineEnd;
  }
  return result;
};

const isSafeWorkspaceRelativePath = (filePath: string): boolean =>
  !filePath.startsWith("/") &&
  !filePath.startsWith("\\") &&
  !filePath.includes("..") &&
  !/^[a-zA-Z]:[\\/]/.test(filePath);

/**
 * Delete one task and clean up any in-code TODO references that it owns
 * or that some other tasks hold to it (references).
 * For consistent behavior, this function is reused by
 * the single-task delete and the "remove all tasks in a column" action
 * A failing in-code write never aborts the deletion (it is surfaced as a warning).
 */
async function deleteTaskWithCodeCleanup(taskId: string): Promise<void> {
  const board = await DataManager.loadBoard();
  const task = board?.tasks[taskId];
  if (!task) {return;}
  const todoId = task.codeReference?.todoId;
  const filePath = task.codeReference?.filePath;
  if (todoId && filePath && isSafeWorkspaceRelativePath(filePath)) {
    // When deleting a linked task, we essentially try to unhook the code;
    // there are some bits we intentionally leave behind - but not broken relations.
    // The deleted task's own comment may still declare relations (e.g. `[|] task`);
    // those edges no longer exist in the board, so we scrub them before demoting
    // (the marker is still present here, which is what locates the comment).
    await removeTodoCommentRelationsFromFile(filePath, todoId);
    // Demote: strip the marker token but keep the comment body itself.
    await removeMarkerFromFile(filePath, todoId);
  }
  // Best-effort cleanup: remove dangling in-code relations in OTHER tasks
  // that pointed at the deleted task (e.g. `[!] task-gone {Gone}`).
  // A failing write must never abort the deletion,
  // so we collect the failed files and surface a single warning afterwards.
  const otherLinked = Object.values(board.tasks).filter(
    (other) =>
      other.id !== taskId &&
      Boolean(other.codeReference?.todoId && other.codeReference?.filePath) &&
      isSafeWorkspaceRelativePath(other.codeReference!.filePath!),
  );
  const seen = new Set<string>();
  const failedFiles: string[] = [];
  for (const other of otherLinked) {
    const linkedPath = other.codeReference!.filePath!;
    const pairKey = `${linkedPath}::${other.codeReference!.todoId}`;
    // NOTE : `otherLinked` already excludes the deleted task, and every task has a unique marker,
    // so a task living in the SAME file as the deleted one is still processed;
    // its comment is located by its own marker, independent of the deleted task's.
    // Do NOT skip by file, otherwise a sibling task's dangling relation line would survive.
    if (seen.has(pairKey)) {continue;}
    seen.add(pairKey);
    if (!await removeDanglingRelationFromFile(linkedPath, other.codeReference!.todoId!, taskId)) {
      failedFiles.push(linkedPath);
    }
  }
  if (failedFiles.length > 0) {
    vscode.window.showWarningMessage(
      t("Some in-code relations to the deleted task could not be cleaned: {0}", failedFiles.join(", ")),
    );
  }
  await DataManager.deleteTask(taskId);
}

/** Board-side relation (type + target task id). */
type BoardRelation = { type: LynvoTaskRelationType; targetTaskId: string };

/** A checklist item coming from the webview (id present only for existing items). */
type IncomingChecklistItem = { id?: string; text: string; done: boolean };

const asChecklistItems = (
  value: unknown,
): IncomingChecklistItem[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((entry) => {
    if (!isRecord(entry)) {
      return [];
    }
    const text = asString(entry.text);
    if (!text) {
      return [];
    }
    return [
      {
        id: asString(entry.id) || undefined,
        text,
        done: asBoolean(entry.done) === true,
      },
    ];
  });
};

const asRelationTargets = (value: unknown): BoardRelation[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((entry) => {
    if (!isRecord(entry)) {
      return [];
    }
    const type = asRelationType(entry.type);
    const targetTaskId = asString(entry.targetTaskId);
    if (!type || !targetTaskId) {
      return [];
    }
    return [{ type, targetTaskId }];
  });
};

/**
 * Reconcile an incoming full checklist against the board's current one.
 * The `updated` items carry only the field(s) that actually changed,
 * so that the resulting activity is classified correctly (rename vs complete/reopen).
 */
const diffChecklist = (
  existing: Array<{ id: string; text: string; done: boolean }>,
  incoming: IncomingChecklistItem[],
): {
  added: Array<{ text: string; done: boolean }>;
  updated: Array<{ id: string; text?: string; done?: boolean }>;
  removed: string[];
} => {
  const incomingIds = new Set(
    incoming.map((item) => item.id).filter((id): id is string => Boolean(id)),
  );
  const removed = existing
    .filter((entry) => !incomingIds.has(entry.id))
    .map((entry) => entry.id);

  const updated: Array<{ id: string; text?: string; done?: boolean }> = [];
  for (const item of incoming) {
    if (!item.id) {
      continue;
    }
    const entry = existing.find((candidate) => candidate.id === item.id);
    if (!entry) {
      continue;
    }
    const change: { id: string; text?: string; done?: boolean } = { id: item.id };
    if (entry.text !== item.text) {
      change.text = item.text;
    }
    if (entry.done !== item.done) {
      change.done = item.done;
    }
    if (change.text !== undefined || change.done !== undefined) {
      updated.push(change);
    }
  }

  const added = incoming
    .filter((item) => !item.id)
    .map((item) => ({ text: item.text, done: item.done }));

  return { added, updated, removed };
};

/**
 * Apply a set of "owner task -> desired own relations" assignments
 * to a shallow clone of the board's tasks.
 * The result is a board object whose relation data reflects a pending change,
 * used only to derive each affected task's full relation set (own + derived `blocks`)
 * so that the in-code comment renders the correct relation lines (schema 3.0.0 canonical model).
 */
const withSimulatedRelations = (
  board: LynvoBoard,
  assignments: Record<string, BoardRelation[]>,
): LynvoBoard => {
  const tasks: Record<string, LynvoTask> = {};
  for (const [id, task] of Object.entries(board.tasks)) {
    tasks[id] = { ...task, relations: (task.relations || []).slice() };
  }
  for (const [ownerId, desired] of Object.entries(assignments)) {
    const owner = tasks[ownerId];
    if (!owner) {continue;}
    owner.relations = desired.map((relation, index) => ({
      id: `sim-${ownerId}-${index}`,
      type: relation.type,
      targetTaskId: relation.targetTaskId,
      createdAt: 0,
    })) as LynvoTaskRelation[];
  }
  return { ...board, tasks };
};

/** The render-ready relation lines (`type` + `target`) for a task, derived from a board. */
const fullRelationLines = (
  board: LynvoBoard,
  taskId: string,
): BoardRelation[] =>
  fullRelationsForTask(board, taskId).map((relation) => ({
    type: relation.type,
    targetTaskId: relation.targetTaskId,
  }));

/** The render-ready `[@]` assignee line for a task (canonical `id-... "name@domain"`), or undefined. */
const fullAssigneeLine = (board: LynvoBoard, taskId: string): string | undefined => {
  const identityId = board.tasks[taskId]?.assigneeId;
  if (!identityId) {return undefined;}
  const identity = board.identities?.[identityId];
  return identity ? formatAssigneeRef(identity) : identityId;
};

/** The render-ready `[@]` assignee line for a given identity id (the desired value), or undefined. */
const assigneeLineForIdentity = (board: LynvoBoard, identityId: string | undefined): string | undefined => {
  if (!identityId) {return undefined;}
  const identity = board.identities?.[identityId];
  return identity ? formatAssigneeRef(identity) : identityId;
};

const CODE_SYNC_ERROR =
  "Could not write to the linked code file. The board was not updated — fix the file and try again.";

/**
 * Propagate a linked task's comment content (title, description,
 * and the given or current checklist/relations) to the in-code TODO comment,
 * writing the live/unsaved buffer when available (never forcing a save).
 * Returns false when the file could not be written, so the caller can abort.
 * Note : Also returns true (after doing nothing) when the task is not code-linked.
 */
async function syncLinkedTaskToCode(
  board: LynvoBoard,
  taskId: string,
  override?: {
    title?: string;
    description?: string;
    checklist?: TodoBodyChecklistItem[];
    relations?: BoardRelation[];
    assignee?: string;
  },
): Promise<boolean> {
  const task = board.tasks[taskId];
  const { todoId, filePath } = task?.codeReference || {};
  if (!todoId || !filePath || !isSafeWorkspaceRelativePath(filePath)) {
    return true;
  }
  if (!isInCodeEditingEnabled()) {
    return true;
  }
  const checklist =
    override?.checklist ??
    (task.checklist || []).map((entry) => ({ text: entry.text, done: entry.done }));
  const relations = override?.relations ?? fullRelationLines(board, taskId);
  const assignee = override?.assignee !== undefined
    ? override.assignee
    : fullAssigneeLine(board, taskId);
  const payload: TodoCommentPayload = {
    title: override?.title ?? task.title,
    description: override?.description ?? task.description,
    checklist,
    relations: relations.map((relation) => ({
      type: relation.type,
      target: `${relation.targetTaskId} {${board.tasks[relation.targetTaskId]?.title || relation.targetTaskId}}`,
    })),
    assignee,
  };
  return await replaceTodoComment(filePath, todoId, payload);
}

const asTaskReorderUpdates = (
  value: unknown,
): Array<{
  id: string;
  status: string;
  position: number;
  isDraggedTask?: boolean;
}> => {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((item) => {
    if (!isRecord(item)) {
      return [];
    }
    const id = asString(item.id);
    const status = asString(item.status);
    const position = asNumber(item.position);
    if (!id || !status || position === undefined) {
      return [];
    }
    return [
      { id, status, position, isDraggedTask: asBoolean(item.isDraggedTask) },
    ];
  });
};

const asColumnReorderUpdates = (
  value: unknown,
): Array<{ id: string; position: number }> => {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((item) => {
    if (!isRecord(item)) {
      return [];
    }
    const id = asString(item.id);
    const position = asNumber(item.position);
    if (!id || position === undefined) {
      return [];
    }
    return [{ id, position }];
  });
};

export class LynvoPanel {
  public static currentPanel: LynvoPanel | undefined;
  private readonly _panel: vscode.WebviewPanel;
  private _disposables: vscode.Disposable[] = [];

  private constructor(panel: vscode.WebviewPanel, extensionUri: vscode.Uri) {
    this._panel = panel;
    this._panel.onDidDispose(() => this.dispose(), null, this._disposables);
    this._panel.webview.html = this._getWebviewContent(
      this._panel.webview,
      extensionUri,
    );
    this._setWebviewMessageListener(this._panel.webview);
  }

  public static render(
    extensionUri: vscode.Uri,
    initialView: LynvoView = LYNVO_PANELS_VISIBLE_FALLBACK,
  ) {
    // A panel hidden by the lynvo.visiblePanels setting is not openable on demand:
    // open on the first visible panel instead, and tell the user why.
    if (LynvoPanel.isPanelHidden(initialView)) {
      vscode.window.showInformationMessage(
        t("This Panel is currently hidden per your preferences. See the extension settings."),
      );
      initialView = LynvoPanel.firstVisiblePanel();
    }
    if (LynvoPanel.currentPanel) {
      LynvoPanel.currentPanel._panel.reveal(vscode.ViewColumn.One);
      // Re-apply the active-language bundle on every reveal:
      // the webview's runtime bundle can go stale
      // (VS Code may re-navigate it to its original seed HTML)
      // while the native sidebar keeps its refreshed labels.
      // Pushing the current host bundle keeps the two in sync.
      LynvoPanel.currentPanel._panel.webview.postMessage({
        command: "setLanguage",
        bundle: getWebviewBundle(),
        lang: getResolvedLanguage(),
      });
      LynvoPanel.currentPanel._panel.webview.postMessage({
        command: "switchView",
        view: initialView,
      });
    } else {
      const panel = vscode.window.createWebviewPanel(
        "lynvoBoard",
        t("Lynvo - Project Board"),
        vscode.ViewColumn.One,
        {
          enableScripts: true,
          localResourceRoots: [vscode.Uri.joinPath(extensionUri, "dist")],
        },
      );
      LynvoPanel.currentPanel = new LynvoPanel(panel, extensionUri);
      LynvoPanel.currentPanel._panel.webview.postMessage({
        command: "switchView",
        view: initialView,
      });
    }
  }

  /**
   * Column-name fragments (lynvo.columnsOfCompletions setting) that offer the
   * "remove linked TODO comments" nudge. An explicit empty list is honored
   * as "no column"; a missing/invalid value falls back to none as we cannot
   * guess what the end-user wants as completion column name.
   */
  private static getCompletionColumns(): string[] {
    try {
      const raw = vscode.workspace.getConfiguration("lynvo").get<unknown>("columnsOfCompletions");
      if (!Array.isArray(raw)) {return [];}
      return raw
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
    } catch {
      return [];
    }
  }

  /**
   * Column-name fragments (lynvo.columnsOfProgression setting) whose tasks are
   * considered Active / In Progress for the Insights "In progress" metric.
   * An explicit empty list is honored as "no column"; a missing/invalid value
   * falls back to none as we cannot guess what the end-user wants as
   * progression column name.
   */
  private static getProgressionColumns(): string[] {
    try {
      const raw = vscode.workspace.getConfiguration("lynvo").get<unknown>("columnsOfProgression");
      if (!Array.isArray(raw)) {return [];}
      return raw
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
    } catch {
      return [];
    }
  }

  /**
   * Date format (lynvo.dateFormat setting) for due dates and timestamps in the
   * webview: "auto" (follow the system locale), "yyyy/mm/dd", "dd/mm/yyyy",
   * or "mm/dd/yyyy"; anything else falls back to "auto".
   */
  private static getDateFormat(): string {
    const allowed = new Set(["auto", "yyyy/mm/dd", "dd/mm/yyyy", "mm/dd/yyyy"]);
    try {
      const raw = vscode.workspace.getConfiguration("lynvo").get<unknown>("dateFormat");
      if (typeof raw === "string" && allowed.has(raw.trim().toLowerCase())) {
        return raw.trim().toLowerCase();
      }
    } catch {
      // fall through to the default
    }
    return "auto";
  }

  /**
   * Whether a panel is hidden by the lynvo.visiblePanels setting.
   * Matching is case-insensitive, on the panel id or its English name;
   * an empty list keeps all panels visible.
   */
  public static isPanelHidden(view: LynvoView): boolean {
    const visible = LynvoPanel.getVisiblePanels();
    if (visible.length === 0) {return false;}
    const panel = LYNVO_PANELS.find((entry) => entry.id === view);
    const normalize = (entry: string) => entry.trim().toLowerCase();
    return !visible.some(
      (entry) => normalize(entry) === view
      || (panel !== undefined && normalize(entry) === panel.name.toLowerCase()),
    );
  }

  /** First panel (in top-bar order) that is not hidden;
   * falls back to the shared fallback panel when all are hidden.
   */
  private static firstVisiblePanel(): LynvoView {
    return LYNVO_PANELS_ID.find((view) => !LynvoPanel.isPanelHidden(view)) ?? LYNVO_PANELS_VISIBLE_FALLBACK;
  }

  /**
   * Panel names (lynvo.visiblePanels setting) accessible from the top bar.
   * An empty or invalid list keeps all panels visible so that the board is
   * never left without any view.
   */
  private static getVisiblePanels(): string[] {
    try {
      const raw = vscode.workspace.getConfiguration("lynvo").get<unknown>("visiblePanels");
      if (!Array.isArray(raw)) {return [];}
      return raw
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
    } catch {
      return [];
    }
  }

  public static async refreshData() {
    if (LynvoPanel.currentPanel) {
      const board = await DataManager.loadBoard();
      const codeLinkStates = await computeCodeLinkStates(board);
      LynvoPanel.currentPanel._panel.webview.postMessage({
        command: "loadData",
        data: board,
        codeLinkStates,
        remotePending: GitService.getRemotePending(),
        activeIdentityId: DataManager.getActiveIdentityId(),
        completionColumns: LynvoPanel.getCompletionColumns(),
        progressionColumns: LynvoPanel.getProgressionColumns(),
        visiblePanels: LynvoPanel.getVisiblePanels(),
        inCodeEditingEnabled: isInCodeEditingEnabled(),
        dateFormat: LynvoPanel.getDateFormat(),
        taskView: LynvoPanel.getTaskView(),
        lang: getResolvedLanguage(),
      });
    }
  }

  /**
   * An entension-registered callback that persists the "current identity" pointer to
   * the VS Code workspace state. We're keeping it per-machine, and out of the repo.
   */
  private static _persistIdentity: ((id: string | undefined) => Promise<void>) | undefined;

  public static setIdentityPersistence(
    callback: (id: string | undefined) => Promise<void>,
  ): void {
    this._persistIdentity = callback;
  }

  private static async persistIdentity(id: string | undefined): Promise<void> {
    if (this._persistIdentity) {
      await this._persistIdentity(id);
    }
  }

  /**
   * The task card display view (collapsed | normal | full) — a per-user preference.
   * Held in memory and persisted by the extension host into workspaceState so it
   * survives reloads; echoed back to the webview in each `loadData` payload.
   */
  private static _taskView: LynvoTaskView = "normal";

  private static _persistTaskView: ((view: LynvoTaskView) => Promise<void>) | undefined;

  public static setTaskViewPersistence(
    callback: (view: LynvoTaskView) => Promise<void>,
  ): void {
    this._persistTaskView = callback;
  }

  /** Seed the initial view from persisted state; an invalid value falls back to "normal". */
  public static setInitialTaskView(view: LynvoTaskView | undefined): void {
    if (view === "collapsed" || view === "normal" || view === "full") {
      this._taskView = view;
    }
  }

  public static getTaskView(): LynvoTaskView {
    return this._taskView;
  }

  public static async setTaskView(view: LynvoTaskView): Promise<void> {
    this._taskView = view;
    if (this._persistTaskView) {
      await this._persistTaskView(view);
    }
  }

  private static _stateRefreshTimer: ReturnType<typeof setTimeout> | undefined;

  /** Debounced re-check of the code-link states after a linked file changes. */
  public static scheduleCodeLinkStateRefresh(relPath: string): void {
    if (LynvoPanel._stateRefreshTimer) {
      clearTimeout(LynvoPanel._stateRefreshTimer);
    }
    LynvoPanel._stateRefreshTimer = setTimeout(() => {
      LynvoPanel._stateRefreshTimer = undefined;
      void LynvoPanel.refreshCodeLinkStatesFor(relPath);
    }, 400);
  }

  /** Re-check the link state of a specific linked file and push it to the webview. */
  public static async refreshCodeLinkStatesFor(relPath: string): Promise<void> {
    if (!LynvoPanel.currentPanel) {return;}
    const board = await DataManager.loadBoard();
    const linkedFiles = new Set(
      Object.values(board?.tasks || {})
        .filter(
          (task) =>
            task.codeReference?.filePath &&
            isSafeWorkspaceRelativePath(task.codeReference.filePath),
        )
        .map((task) => task.codeReference!.filePath),
    );
    if (!linkedFiles.has(relPath)) {return;}
    const codeLinkStates = await computeCodeLinkStates(board);
    LynvoPanel.currentPanel._panel.webview.postMessage({
      command: "setCodeLinkStates",
      states: codeLinkStates,
    });
  }

  public static postRemotePending(pending: boolean): void {
    if (LynvoPanel.currentPanel) {
      LynvoPanel.currentPanel._panel.webview.postMessage({
        command: "setRemotePending",
        pending,
      });
    }
  }

  /**
   * Re-seed the open webview with the recently-switched l10n bundle
   * to render the UI with the selected display language.
   */
  public static applyLanguage(): void {
    if (LynvoPanel.currentPanel) {
      // Keep the panel tab title in the active language (t() already re-pointed
      // to the new bundle by setLanguage()).
      LynvoPanel.currentPanel._panel.title = t("Lynvo - Project Board");
      LynvoPanel.currentPanel._panel.webview.postMessage({
        command: "setLanguage",
        bundle: getWebviewBundle(),
        lang: getResolvedLanguage(),
      });
    }
  }

  /**
   * Re-sync the in-code TODO comment(s) of the given tasks
   * so that their relation lines match the current board state (schema 3.0.0 canonical model).
   * Used after an action (e.g. Promote) creates relation-edges whose counterpart
   * task is code-linked, so that both halves of a `blocks`/`blocked-by` edge
   * render in their respective comments and the promoted task stays synchronized.
   * Safe with empty/unknown IDs: non-linked tasks are skipped.
   */
  public static async refreshLinkedTaskRelations(taskIds: string[]): Promise<void> {
    if (taskIds.length === 0) {
      return;
    }
    const board = await DataManager.loadBoard();
    if (!board) { return; }
    for (const taskId of taskIds) {
      if (!board.tasks[taskId]) {
        continue;
      }
      await syncLinkedTaskToCode(board, taskId, {
        relations: fullRelationLines(board, taskId),
      });
    }
  }

  private static async refreshDataAndScheduleSync() {
    await LynvoPanel.refreshData();
    GitService.scheduleBoardSync(15000, (result) => {
      if (result.success) {
        LynvoPanel.refreshData();
      }
    });
  }

  /**
   * Clear all stored activities (invoked from the Command Palette command
   * `lynvo.clearActivities`, or the Activity panel's trash button).
   * Asks for confirmation before deleting; no-ops when the board has none.
   */
  public static async clearActivities(): Promise<void> {
    const board = await DataManager.loadBoard();
    if (!board) {
      vscode.window.showWarningMessage(
        t("Lynvo board not found. Open a project folder first."),
      );
      return;
    }
    const activityCount = Object.keys(board.activity || {}).length;
    if (activityCount === 0) {
      vscode.window.showInformationMessage(t("No activity to clear."));
      return;
    }
    const clearLabel = t("Clear");
    const confirmed = await vscode.window.showWarningMessage(
      t("Clear all {0} activities? This cannot be undone.", activityCount),
      { modal: true },
      clearLabel,
    );
    if (confirmed !== clearLabel) {
      return;
    }
    await DataManager.clearActivities();
    vscode.window.showInformationMessage(t("All activities cleared."));
    await LynvoPanel.refreshDataAndScheduleSync();
  }

  public dispose() {
    LynvoPanel.currentPanel = undefined;
    this._panel.dispose();
    while (this._disposables.length) {
      const disposable = this._disposables.pop();
      disposable?.dispose();
    }
  }

  private _setWebviewMessageListener(webview: vscode.Webview) {
    webview.onDidReceiveMessage(
      async (message: WebviewMessage) => {
        if (!isRecord(message) || !asString(message.command)) {
          return;
        }

        switch (message.command) {
          case "requestData": {
            const board = await DataManager.loadBoard();
            const codeLinkStates = await computeCodeLinkStates(board);
            webview.postMessage({
              command: "loadData",
              data: board,
              codeLinkStates,
              activeIdentityId: DataManager.getActiveIdentityId(),
              completionColumns: LynvoPanel.getCompletionColumns(),
              progressionColumns: LynvoPanel.getProgressionColumns(),
              visiblePanels: LynvoPanel.getVisiblePanels(),
              inCodeEditingEnabled: isInCodeEditingEnabled(),
              dateFormat: LynvoPanel.getDateFormat(),
              taskView: LynvoPanel.getTaskView(),
              // Include the current bundle so that a (re)initialized webview
              // (e.g. after VS Code re-navigated it to its seed HTML)
              // renders in the active language, not the stale seed.
              bundle: getWebviewBundle(),
              lang: getResolvedLanguage(),
            });
            return;
          }
          case "switchTaskView": {
            const view = message.view;
            if (view === "collapsed" || view === "normal" || view === "full") {
              await LynvoPanel.setTaskView(view);
            }
            return;
          }
          case "updateTaskStatus": {
            const taskId = asString(message.taskId);
            const newStatus = asString(message.newStatus);
            if (!taskId || !newStatus) {
              return;
            }
            await DataManager.updateTaskStatus(taskId, newStatus);
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "assignTask": {
            const taskId = asString(message.taskId);
            const identityId = asString(message.identityId) || undefined;
            if (!taskId) {
              return;
            }
            const board = await DataManager.loadBoard();
            const task = board?.tasks[taskId];
            if (!task) {
              return;
            }
            // For a linked task, the `[@]` assignee line is bound to the code comment :
            // write the desired assignee to the code BEFORE committing the board, so that
            // a failing write leaves no partial state (the user can fix and retry).
            const isLinked = Boolean(
              task.codeReference?.todoId &&
              task.codeReference?.filePath &&
              isSafeWorkspaceRelativePath(task.codeReference.filePath),
            );
            if (isLinked && task.assigneeId !== identityId) {
              const ok = await syncLinkedTaskToCode(board!, taskId, {
                assignee: assigneeLineForIdentity(board!, identityId),
              });
              if (!ok) {
                vscode.window.showErrorMessage(t(CODE_SYNC_ERROR));
                return;
              }
            }
            await DataManager.assignTask(taskId, identityId);
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "addIdentity": {
            const displayName = asString(message.displayName) || "";
            const sourceId = asString(message.sourceId) || "";
            const board = await DataManager.loadBoard();
            const identities = board?.identities || {};
            const error = DataManager.validateDisplayName(displayName, identities, undefined, sourceId);
            if (error) {
              webview.postMessage({ command: "identityResult", success: false, error });
              return;
            }
            if (!sourceId.trim()) {
              webview.postMessage({
                command: "identityResult",
                success: false,
                error: t("A domain must be selected for the identity."),
              });
              return;
            }
            // The source (provider) is deduced from the selected domain :
            // a remote domain carries its provider (e.g. "github"),
            // a text-based domain is "local".
            const source = board?.domains?.[sourceId.trim()]?.provider || "local";
            const identity = await DataManager.createIdentity(displayName, source, sourceId);
            // Optionally make the newly-created identity the active one right away.
            if (message.setActive === true) {
              DataManager.setActiveIdentityId(identity.id);
              await LynvoPanel.persistIdentity(identity.id);
            }
            LynvoPanel.refreshDataAndScheduleSync();
            webview.postMessage({ command: "identityResult", success: true });
            return;
          }
          case "addLocalDomain": {
            const name = asString(message.name) || "";
            const board = await DataManager.loadBoard();
            const domains = board?.domains || {};
            const error = DataManager.validateDomainName(name, domains);
            if (error) {
              webview.postMessage({ command: "identityResult", success: false, error });
              return;
            }
            // A local domain is a plain text entry : no `provider` to pass.
            await DataManager.addDomain(name);
            LynvoPanel.refreshDataAndScheduleSync();
            webview.postMessage({ command: "identityResult", success: true });
            return;
          }
          case "removeDomain": {
            const name = asString(message.name) || "";
            if (!name) {
              return;
            }
            // "local" is the protected fallback domain: it is never removed.
            if (name === "local") {
              webview.postMessage({ command: "identityResult", success: false, error: t('The "local" domain cannot be removed.') });
              return;
            }
            // Count the identities that live in this domain so that we can choose how to handle them.
            const board = await DataManager.loadBoard();
            const affected = Object.values(board?.identities || {})
              .filter((identity) => identity.sourceId === name).length;

            let keepIdentitiesLocal = true;
            if (affected === 0) {
              // No identities in this domain: a single confirm is enough.
              const removeAction = t("Remove");
              const choice = await vscode.window.showWarningMessage(
                t('Remove domain "{0}"?', name),
                { modal: true },
                removeAction,
              );
              if (choice !== removeAction) {return;} // The user cancelled.
            } else {
              // Identities present: let the user decide what happens to the identities,
              // since this may affect many tasks
              const deleteWithAction = t("Delete, including identities");
              const keepLocalAction = t("Delete, keep identities local");
              const choice = await vscode.window.showWarningMessage(
                t('Remove domain "{0}"? It contains {1} identity(ies).', name, affected),
                { modal: true },
                deleteWithAction,
                keepLocalAction,
              );
              if (choice === deleteWithAction) {
                keepIdentitiesLocal = false;
              } else if (choice === keepLocalAction) {
                keepIdentitiesLocal = true;
              } else {
                return; // The user cancelled.
              }
            }

            // If deleting identities from a remote domain, warn and revoke the provider session.
            if (!keepIdentitiesLocal && affected > 0) {
              const domainProvider = board?.domains?.[name]?.provider;
              if (domainProvider && isRemoteSource(domainProvider)) {
                const providerName = AuthProvider.getProviderDisplayName(domainProvider);
                const revokeAction = t("Delete and revoke");
                const choice = await vscode.window.showWarningMessage(
                  t('This will also revoke your {0} authentication and delete local tokens. Continue?', providerName),
                  { modal: true },
                  revokeAction,
                );
                if (choice !== revokeAction) {return;} // The user cancelled.
                await AuthProvider.revokeSession(domainProvider);
              }
            }
            await DataManager.removeDomain(name, keepIdentitiesLocal);
            // When identities were deleted (keepIdentitiesLocal=false), clean up their
            // `[@]` assignee lines in any linked tasks that still reference them.
            if (!keepIdentitiesLocal) {
              const deletedIds = new Set(
                Object.values(board?.identities || {})
                  .filter((identity) => identity.sourceId === name)
                  .map((identity) => identity.id),
              );
              // Note: after removeDomain, the board no longer has these identities,
              // but tasks that had them as assignee now have assigneeId cleared.
              // We still need to clean up the in-code `[@]` lines by identity id.
              const freshBoard = await DataManager.loadBoard();
              const linkedTasks = Object.values(freshBoard?.tasks || {})
                .filter((task) =>
                  task.codeReference?.todoId &&
                  task.codeReference?.filePath &&
                  isSafeWorkspaceRelativePath(task.codeReference.filePath),
                );
              const failedFiles: string[] = [];
              for (const task of linkedTasks) {
                // Check if this task's in-code `[@]` line references one of the deleted identities.
                for (const deletedId of deletedIds) {
                  if (!await removeDanglingAssigneeFromFile(
                    task.codeReference!.filePath!,
                    task.codeReference!.todoId!,
                    deletedId,
                  )) {
                    failedFiles.push(task.codeReference!.filePath!);
                    break;
                  }
                }
              }
              if (failedFiles.length > 0) {
                vscode.window.showWarningMessage(
                  t("Some in-code assignee lines could not be cleaned: {0}", failedFiles.join(", ")),
                );
              }
            }
            // If the active identity was deleted along with the domain, clear the pointer.
            if (DataManager.getActiveIdentityId() === undefined) {
              await LynvoPanel.persistIdentity(undefined);
            }
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "addRemoteDomain": {
            const provider = asString(message.provider) || "github";
            let user;
            if (provider === "gitlab") {
              user = await AuthProvider.getGitLabUser({ createIfNone: true });
            } else {
              user = await AuthProvider.getGitHubUser({ createIfNone: true });
            }
            if (!user) {
              const providerName = AuthProvider.getProviderDisplayName(provider);
              webview.postMessage({
                command: "identityResult",
                success: false,
                error: t("{0} sign-in was cancelled or failed.", providerName),
              });
              return;
            }
            const board = await DataManager.loadBoard();
            const domains = board?.domains || {};
            const alreadyExists = Object.values(domains).some(
              (domain) => domain.name.toLowerCase() === user.label.toLowerCase(),
            );
            if (!alreadyExists) {
              await DataManager.addDomain(user.label, provider, user.id);
            }
            LynvoPanel.refreshDataAndScheduleSync();
            webview.postMessage({ command: "identityResult", success: true });
            return;
          }
          case "editIdentityName": {
            const identityId = asString(message.identityId);
            const displayName = asString(message.displayName) || "";
            if (!identityId) {
              return;
            }
            const board = await DataManager.loadBoard();
            const identities = board?.identities || {};
            // Duplicate check is scoped to the identity's own domain.
            const error = DataManager.validateDisplayName(
              displayName,
              identities,
              identityId,
              identities[identityId]?.sourceId,
            );
            if (error) {
              webview.postMessage({ command: "identityResult", success: false, error });
              return;
            }
            await DataManager.editIdentityName(identityId, displayName);
            LynvoPanel.refreshDataAndScheduleSync();
            webview.postMessage({ command: "identityResult", success: true });
            return;
          }
          case "setIdentitySkills": {
            const identityId = asString(message.identityId);
            const rawSkills = asStringArray(message.skills);
            if (!identityId || !rawSkills) {
              return;
            }
            const board = await DataManager.loadBoard();
            const labels = board?.labels || {};
            // Every skill must be the reserved All-Trade token or a known label id.
            const invalid = rawSkills.filter(
              (skill) => skill !== ALL_TRADE_SKILL && !labels[skill],
            );
            if (invalid.length > 0) {
              webview.postMessage({
                command: "identityResult",
                success: false,
                error: t("One or more skills are not a known label."),
              });
              return;
            }
            await DataManager.setIdentitySkills(identityId, rawSkills);
            LynvoPanel.refreshDataAndScheduleSync();
            webview.postMessage({ command: "identityResult", success: true });
            return;
          }
          case "removeIdentity": {
            const identityId = asString(message.identityId);
            if (!identityId) {
              return;
            }
            // Deleting an identity only removes it (and unassigns its tasks):
            // it does NOT revoke the provider's authentication or the domain.
            // Revocation is a separate, deliberate action (domain deletion,
            // or the provider's own sign-out).
            // Capture linked tasks assigned to this identity BEFORE deletion,
            // so that we can clean up their in-code `[@]` line afterwards.
            const boardBefore = await DataManager.loadBoard();
            const identityTarget = boardBefore?.identities?.[identityId];
            if (identityTarget) {
              const deleteMessage = t('Delete "{0}"?', identityTarget.displayName);
              const deleteAction = t("Delete");
              const choice = await vscode.window.showWarningMessage(
                deleteMessage,
                { modal: true },
                deleteAction,
              );
              if (choice !== deleteAction) {return;} // The user cancelled.
            }
            const linkedAssignees = Object.values(boardBefore?.tasks || {})
              .filter((task) =>
                task.assigneeId === identityId &&
                task.codeReference?.todoId &&
                task.codeReference?.filePath &&
                isSafeWorkspaceRelativePath(task.codeReference.filePath),
              )
              .map((task) => ({
                filePath: task.codeReference!.filePath!,
                todoId: task.codeReference!.todoId!,
              }));
            await DataManager.removeIdentity(identityId);
            // Best-effort cleanup of the `[@]` assignee line in linked tasks.
            const failedFiles: string[] = [];
            for (const ref of linkedAssignees) {
              if (!await removeDanglingAssigneeFromFile(ref.filePath, ref.todoId, identityId)) {
                failedFiles.push(ref.filePath);
              }
            }
            if (failedFiles.length > 0) {
              vscode.window.showWarningMessage(
                t("Some in-code assignee lines could not be cleaned: {0}", failedFiles.join(", ")),
              );
            }
            // If the removed identity was the current pointer, persist the cleared pointer.
            if (DataManager.getActiveIdentityId() === undefined) {
              await LynvoPanel.persistIdentity(undefined);
            }
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "setCurrentIdentity": {
            const identityId = asString(message.identityId) || undefined;
            DataManager.setActiveIdentityId(identityId);
            await LynvoPanel.persistIdentity(identityId);
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "reorderTasks": {
            const updates = asTaskReorderUpdates(message.updates);
            if (updates.length === 0) {
              return;
            }
            await DataManager.reorderTasks(updates);
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "createTask": {
            const title = asString(message.title);
            if (!title) {
              return;
            }
            // Task titles are unique: reject a duplicate (case-insensitive).
            const board = await DataManager.loadBoard();
            if (board && DataManager.hasTaskWithTitle(board, title)) {
              // Refuse the creation but keep the Task Creation View open
              // so that the user's draft (title, description, ...) is not lost.
              // Surface the reason inline in the webview instead of a one-off popup.
              webview.postMessage({
                command: "createTaskResult",
                success: false,
                error: t('A task named "{0}" already exists. Task names must be unique.', title.trim()),
              });
              return;
            }
            await DataManager.createTask(
              title,
              asString(message.description) || "",
              asString(message.targetColId),
              asStringArray(message.labelIds),
              asCodeReference(message.codeReference),
              asPriority(message.priority),
              asNumber(message.dueDate),
              [],
              [],
              asString(message.assigneeId),
            );
            webview.postMessage({ command: "createTaskResult", success: true });
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "editTask": {
            const taskId = asString(message.taskId);
            const title = asString(message.title);
            const description = asString(message.description) || "";
            if (!taskId || !title) {
              return;
            }
            if (!isPriority(message.priority as string)) {
              LynvoLog.error("LynvoPanel : editTask : the priority provided is not a valid priority.");
              return;
            }
            const board = await DataManager.loadBoard();
            const task = board?.tasks[taskId];
            if (!task) {
              return;
            }

            const labelIds = asStringArray(message.labelIds) || [];
            const priority = message.priority as Priority;
            const dueDate = asNumber(message.dueDate);
            // The edit form sends the FULL desired checklist and relations
            // (existing items keep their id, new items have none)
            // so a single Save action will commits every change atomically.
            // If a field is absent, that section is treated as unchanged.
            const effectiveChecklist: IncomingChecklistItem[] = Array.isArray(message.checklist)
              ? asChecklistItems(message.checklist)
              : (task.checklist || []).map((entry) => ({ id: entry.id, text: entry.text, done: entry.done }));
            // When the webview omits relations, treat them as unchanged:
            // the task's FULL set (own + derived `blocks`), not just the stored own ones.
            const effectiveRelations: BoardRelation[] = Array.isArray(message.relations)
              ? asRelationTargets(message.relations)
              : fullRelationLines(board, taskId);

            const fieldsHasChanged =
              task.title !== title ||
              task.description !== description ||
              JSON.stringify(task.labelIds || []) !== JSON.stringify(labelIds) ||
              task.priority !== priority ||
              (task.dueDate ?? null) !== (dueDate ?? null);

            const checklistDiff = diffChecklist(task.checklist || [], effectiveChecklist);
            // Reconcile the task's FULL relation set (own + derived `blocks`)
            // against the desired set, comparing by canonical edge key (schema 3.0.0).
            const relationsPlan = planRelationChanges(board, taskId, effectiveRelations);
            const checklistHasChanged =
              checklistDiff.added.length > 0 ||
              checklistDiff.updated.length > 0 ||
              checklistDiff.removed.length > 0;
            const relationsHasChanged =
              relationsPlan.edgeToAdd.length > 0 || relationsPlan.edgeToRemove.length > 0;

            if (!fieldsHasChanged && !checklistHasChanged && !relationsHasChanged) {
              return;
            }

            const todoId = task.codeReference?.todoId;
            const filePath = task.codeReference?.filePath;
            const isLinked = Boolean(
              todoId && filePath && isSafeWorkspaceRelativePath(filePath),
            );

            // For a promoted task, selected fields are bound to the in-code TODO comment :
            // Title, Description, Checklist, Relations.
            // We write the code BEFORE committing the board;
            // if any linked write fails,
            // we keep no partial state so the user can fix the file and retry.
            // The FINAL relation state after this save (adds + removals),
            // used to render the in-code comment(s) consistently (schema 3.0.0).
            const finalBoard = applyRelationPlan(board, taskId, relationsPlan);

            if (isLinked) {
              const okSelf = await syncLinkedTaskToCode(board, taskId, {
                title,
                description,
                checklist: effectiveChecklist.map((entry) => ({ text: entry.text, done: entry.done })),
                relations: fullRelationLines(finalBoard, taskId),
              });
              if (!okSelf) {
                vscode.window.showErrorMessage(t(CODE_SYNC_ERROR));
                return;
              }
            }

            // `blocks`/`blocked-by` are reciprocal and render on BOTH comments.
            // The counterpart task holds the other half of the edge and is
            // often the one that is code-linked (even when the edited task is not),
            // so we refresh its in-code comment regardless of the edited task's link state.
            for (const targetId of findChangedCounterpartIds(relationsPlan)) {
              if (!board.tasks[targetId] || targetId === taskId) {continue;}
              const okTarget = await syncLinkedTaskToCode(board, targetId, {
                relations: fullRelationLines(finalBoard, targetId),
              });
              if (!okTarget) {
                vscode.window.showErrorMessage(t(CODE_SYNC_ERROR));
                return;
              }
            }

            // Commit the board changes (remove, then update, then add).
            if (fieldsHasChanged) {
              await DataManager.editTask(
                taskId,
                title,
                description,
                labelIds,
                priority,
                dueDate,
              );
            }
            for (const id of checklistDiff.removed) {
              await DataManager.deleteChecklistItem(taskId, id);
            }
            for (const update of checklistDiff.updated) {
              if (update.text !== undefined && update.done !== undefined) {
                // Both changed: emit a rename then the completion/reopen,
                // so that the Activity log stays accurate.
                await DataManager.updateChecklistItem(taskId, update.id, { text: update.text });
                await DataManager.updateChecklistItem(taskId, update.id, { done: update.done });
              } else {
                await DataManager.updateChecklistItem(taskId, update.id, {
                  text: update.text,
                  done: update.done,
                });
              }
            }
            for (const item of checklistDiff.added) {
              await DataManager.addChecklistItem(taskId, item.text, item.done);
            }
            // Commit relation changes by canonical edge :
            // a derived `blocks` is removed from or added onto its owner task (schema 3.0.0).
            for (const edge of relationsPlan.edgeToRemove) {
              await DataManager.deleteTaskRelation(edge.ownerId, edge.relationId);
            }
            for (const relation of relationsPlan.edgeToAdd) {
              await DataManager.addTaskRelation(taskId, relation.targetTaskId, relation.type);
            }

            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "copyTaskId": {
            const taskId = asString(message.taskId);
            if (!taskId) {
              return;
            }
            const title = asString(message.title);
            // Copy the Lynvo reference form: `task-id {Title}`.
            await vscode.env.clipboard.writeText(
              title ? `${taskId} {${title}}` : taskId,
            );
            vscode.window.showInformationMessage(t("Task ID copied to clipboard."));
            return;
          }
          case "copyIdentity": {
            const identityId = asString(message.identityId);
            if (!identityId) {
              return;
            }
            const displayName = asString(message.displayName);
            const sourceId = asString(message.sourceId);
            // Copy the Lynvo reference form: `id-... "displayName@domain"`.
            await vscode.env.clipboard.writeText(
              displayName && sourceId
                ? `${identityId} "${displayName}@${sourceId}"`
                : identityId,
            );
            vscode.window.showInformationMessage(t("Identity copied to clipboard."));
            return;
          }
          case "deleteTask": {
            const taskId = asString(message.taskId);
            if (!taskId) {
              return;
            }
            const board = await DataManager.loadBoard();
            const task = board?.tasks[taskId];
            const todoId = task?.codeReference?.todoId;
            const filePath = task?.codeReference?.filePath;
            const hasMarker = Boolean(
              todoId && filePath && isSafeWorkspaceRelativePath(filePath),
            );
            const deleteLabel = t("Delete");
            const confirmTask = await vscode.window.showWarningMessage(
              hasMarker
                ? t("Delete task and remove its Lynvo marker from the file?")
                : t("Delete task?"),
              { modal: true },
              deleteLabel,
            );
            if (confirmTask === deleteLabel) {
              await deleteTaskWithCodeCleanup(taskId);
              LynvoPanel.refreshDataAndScheduleSync();
            }
            return;
          }
          case "createColumn": {
            const title = asString(message.title);
            if (!title) {
              return;
            }
            await DataManager.createColumn(
              title,
              asString(message.color) || "var(--vscode-charts-blue)",
            );
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "editColumn": {
            const colId = asString(message.colId);
            const title = asString(message.title);
            if (!colId || !title) {
              return;
            }
            await DataManager.editColumn(
              colId,
              title,
              asString(message.color) || "var(--vscode-charts-blue)",
            );
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "deleteColumn": {
            const colId = asString(message.colId);
            if (!colId) {
              return;
            }
            const deleteLabel = t("Delete");
            const confirmCol = await vscode.window.showWarningMessage(
              t("Delete column? ALL TASKS inside will be deleted."),
              { modal: true },
              deleteLabel,
            );
            if (confirmCol === deleteLabel) {
              await DataManager.deleteColumn(colId);
              LynvoPanel.refreshDataAndScheduleSync();
            }
            return;
          }
          case "clearColumnTasks": {
            const colId = asString(message.colId);
            if (!colId) {
              return;
            }
            const board = await DataManager.loadBoard();
            if (!board) {
              return;
            }
            const tasksInColumn = Object.values(board.tasks).filter(
              (task) => task.status === colId,
            );
            if (tasksInColumn.length === 0) {
              vscode.window.showInformationMessage(t("This column has no tasks to remove."));
              return;
            }
            const removeLabel = t("Remove all tasks");
            const confirmClear = await vscode.window.showWarningMessage(
              t("Remove all {0} task(s) in this column? The column itself will be kept.", tasksInColumn.length),
              { modal: true },
              removeLabel,
            );
            if (confirmClear !== removeLabel) {
              return;
            }
            for (const task of tasksInColumn) {
              await deleteTaskWithCodeCleanup(task.id);
            }
            vscode.window.showInformationMessage(
              t("Removed {0} task(s) from the column.", tasksInColumn.length),
            );
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "setTaskDueDate": {
            const taskId = asString(message.taskId);
            if (!taskId) { return; }
            const dueDate = asNumber(message.dueDate);
            if (dueDate === undefined) {
              // Assuming dueDate is intentionally set as undefined,
              // we go ahead with deleting the due date.
              // It's only the Tray cell that calls `dropTaskOnDay`
              // with an undefined value as "delete this" sentinel.
              // If that change, we'll have to change the sentinel value.
              await DataManager.deleteTaskDueDate(taskId);
            }
            else {
              await DataManager.updateTaskDueDate(taskId, dueDate);
            }
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "setTaskPriority": {
            const taskId = asString(message.taskId);
            if (!taskId) { return; }
            if (!isPriority(message.priority as string)) { return; }
            await DataManager.updateTaskPriority(taskId, message.priority as Priority);
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "clearDayTasks": {
            const day = asNumber(message.day);
            if (day === undefined) {
              return;
            }
            const board = await DataManager.loadBoard();
            if (!board) {
              return;
            }
            // The Cell #0 is the Tray cell, that contains tasks with "no due date".
            const isTrayCell = day === 0;
            // An optional inclusive day range (Calendar Shift+click selection).
            const dayEnd = asNumber(message.dayEnd);
            const isRange = !isTrayCell && dayEnd !== undefined && dayEnd > day;
            let tasksOnDay: LynvoTask[];
            if (isTrayCell) {
              tasksOnDay = Object.values(board.tasks).filter(
                (task) => typeof task.dueDate !== "number",
              );
            } else {
              // A single day, or every day of the inclusive selection range.
              const last = isRange ? dayEnd : day;
              const byId = new Map<string, LynvoTask>();
              const cursor = new Date(day);
              cursor.setHours(0, 0, 0, 0);
              const stop = new Date(last);
              while (cursor.getTime() <= stop.getTime()) {
                const start = cursor.getTime();
                const end = new Date(cursor);
                end.setDate(end.getDate() + 1);
                Object.values(board.tasks)
                  .filter(
                    (task) =>
                      typeof task.dueDate === "number" &&
                      task.dueDate >= start &&
                      task.dueDate < end.getTime(),
                  )
                  .forEach((task) => byId.set(task.id, task));
                cursor.setDate(cursor.getDate() + 1);
              }
              tasksOnDay = Array.from(byId.values());
            }
            if (tasksOnDay.length === 0) {
              vscode.window.showInformationMessage(
                isTrayCell
                  ? t("No task without a due date to remove.")
                  : t("This day has no tasks to remove."),
              );
              return;
            }
            const removeLabel = t("Remove all tasks");
            const confirmClear = await vscode.window.showWarningMessage(
              isTrayCell
                ? t("Remove all {0} task(s) without a due date?", tasksOnDay.length)
                : isRange
                  ? t("Remove all {0} task(s) due in this selection?", tasksOnDay.length)
                  : t("Remove all {0} task(s) due on this day?", tasksOnDay.length),
              { modal: true },
              removeLabel,
            );
            if (confirmClear !== removeLabel) {
              return;
            }
            for (const task of tasksOnDay) {
              await deleteTaskWithCodeCleanup(task.id);
            }
            vscode.window.showInformationMessage(
              isTrayCell
                ? t("Removed {0} task(s) without a due date.", tasksOnDay.length)
                : isRange
                  ? t("Removed {0} task(s) from the selection.", tasksOnDay.length)
                  : t("Removed {0} task(s) from the day.", tasksOnDay.length),
            );
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "clearDayDueDates": {
            // Clear due dates of the tasks on the specified day.
            // Used by the nudge from the Calendar, so that the
            // past due tasks moves into the "no due date space" (Tray).
            const day = asNumber(message.day);
            if (day === undefined || day === 0) {
              return;
            }
            const board = await DataManager.loadBoard();
            if (!board) {
              return;
            }
            // A plain day, or an inclusive day range (Calendar Shift+click).
            // Only past-due tasks (before today) are cleared.
            const dayEnd = asNumber(message.dayEnd);
            const isRange = dayEnd !== undefined && dayEnd > day;
            const start = new Date(day);
            start.setHours(0, 0, 0, 0);
            const end = new Date(dayEnd && dayEnd > day ? dayEnd : day);
            end.setHours(0, 0, 0, 0);
            end.setDate(end.getDate() + 1);
            const today = new Date();
            today.setHours(0, 0, 0, 0);
            const pastDueTasks = Object.values(board.tasks).filter(
              (task) =>
                typeof task.dueDate === "number" &&
                task.dueDate >= start.getTime() &&
                task.dueDate < end.getTime() &&
                task.dueDate < today.getTime(),
            );
            if (pastDueTasks.length === 0) {
              return;
            }
            const removeLabel = t("Remove due dates");
            const confirmed = await vscode.window.showWarningMessage(
              isRange
                ? t("Remove the due date of {0} task(s) in this selection? They will move into the Tray (no due date).", pastDueTasks.length)
                : t("Remove the due date of {0} task(s) on this day? They will move into the Tray (no due date).", pastDueTasks.length),
              { modal: true },
              removeLabel,
            );
            if (confirmed !== removeLabel) {
              return;
            }
            for (const task of pastDueTasks) {
              await DataManager.deleteTaskDueDate(task.id);
            }
            vscode.window.showInformationMessage(
              t("Removed {0} due date(s). The task(s) are now in the Tray.", pastDueTasks.length),
            );
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "clearPriorityTasks": {
            // Delete every task that has the given (normalized) priority.
            // Used by the Broom button of the Eisenhower panel.
            if (!isPriority(message.priority as string)) {
              LynvoLog.error("LynvoPanel : clearPriorityTasks : the priority provided is not a valid priority.");
              return;
            }
            const priority = message.priority as Priority;
            const board = await DataManager.loadBoard();
            if (!board) {
              return;
            }
            const tasksInPriority = Object.values(board.tasks).filter(
              (task) => task.priority === priority,
            );
            if (tasksInPriority.length === 0) {
              vscode.window.showInformationMessage(
                t("No task with {0} priority to remove.", t(priority)),
              );
              return;
            }
            const removeLabel = t("Remove all tasks");
            const confirmClear = await vscode.window.showWarningMessage(
              t("Remove all {0} task(s) with {1} priority?", tasksInPriority.length, t(priority)),
              { modal: true },
              removeLabel,
            );
            if (confirmClear !== removeLabel) {
              return;
            }
            for (const task of tasksInPriority) {
              await deleteTaskWithCodeCleanup(task.id);
            }
            vscode.window.showInformationMessage(
              t("Removed {0} task(s) with {1} priority.", tasksInPriority.length, t(priority)),
            );
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "clearActivities": {
            await LynvoPanel.clearActivities();
            return;
          }
          case "reorderColumns": {
            const updates = asColumnReorderUpdates(message.updates);
            if (updates.length === 0) {
              return;
            }
            await DataManager.reorderColumns(updates);
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "createLabel": {
            const name = asString(message.name);
            if (!name) {
              return;
            }
            await DataManager.createLabel(
              name,
              asString(message.color) || "#f85149",
            );
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "updateLabel": {
            const labelId = asString(message.labelId);
            if (!labelId) {
              return;
            }
            await DataManager.updateLabel(
              labelId,
              asString(message.name) || "",
              asString(message.color) || "#f85149",
            );
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "deleteLabel": {
            const labelId = asString(message.labelId);
            if (!labelId) {
              return;
            }
            await DataManager.deleteLabel(labelId);
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "addChecklistItem": {
            const taskId = asString(message.taskId);
            const text = asString(message.text);
            if (!taskId || !text) {
              return;
            }
            const board = await DataManager.loadBoard();
            const task = board?.tasks[taskId];
            if (board && task) {
              const checklist = [
                ...(task.checklist || []).map((entry) => ({ text: entry.text, done: entry.done })),
                { text: text.trim(), done: false },
              ];
              const ok = await syncLinkedTaskToCode(board, taskId, {
                checklist,
                relations: fullRelationLines(board, taskId),
              });
              if (!ok) {
                vscode.window.showErrorMessage(t(CODE_SYNC_ERROR));
                return;
              }
            }
            await DataManager.addChecklistItem(taskId, text);
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "updateChecklistItem": {
            const taskId = asString(message.taskId);
            const itemId = asString(message.itemId);
            if (!taskId || !itemId) {
              return;
            }
            const newText = asString(message.text);
            const newDone = asBoolean(message.done);
            const board = await DataManager.loadBoard();
            const task = board?.tasks[taskId];
            if (board && task) {
              const checklist = (task.checklist || []).map((entry) =>
                entry.id === itemId
                  ? {
                      text: typeof newText === "string" ? newText.trim() : entry.text,
                      done: typeof newDone === "boolean" ? newDone : entry.done,
                    }
                  : { text: entry.text, done: entry.done },
              );
              const ok = await syncLinkedTaskToCode(board, taskId, {
                checklist,
                relations: fullRelationLines(board, taskId),
              });
              if (!ok) {
                vscode.window.showErrorMessage(t(CODE_SYNC_ERROR));
                return;
              }
            }
            await DataManager.updateChecklistItem(taskId, itemId, {
              text: newText,
              done: newDone,
            });
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "deleteChecklistItem": {
            const taskId = asString(message.taskId);
            const itemId = asString(message.itemId);
            if (!taskId || !itemId) {
              return;
            }
            const board = await DataManager.loadBoard();
            const task = board?.tasks[taskId];
            if (board && task) {
              const checklist = (task.checklist || [])
                .filter((entry) => entry.id !== itemId)
                .map((entry) => ({ text: entry.text, done: entry.done }));
              const ok = await syncLinkedTaskToCode(board, taskId, {
                checklist,
                relations: fullRelationLines(board, taskId),
              });
              if (!ok) {
                vscode.window.showErrorMessage(t(CODE_SYNC_ERROR));
                return;
              }
            }
            await DataManager.deleteChecklistItem(taskId, itemId);
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "addTaskRelation": {
            const taskId = asString(message.taskId);
            const targetTaskId = asString(message.targetTaskId);
            const relationType = asRelationType(message.relationType);
            if (!taskId || !targetTaskId || !relationType || taskId === targetTaskId) {
              return;
            }
            const board = await DataManager.loadBoard();
            if (!board) {return;}
            // Canonicalize (schema 3.0.0):
            // a "blocks" edge is stored on the target task as a reciprocal "blocked-by".
            const { ownerId, storedType, targetId } = canonicalizeRelation(
              taskId,
              relationType,
              targetTaskId,
            );
            if (ownerId === targetId || !board.tasks[ownerId] || !board.tasks[targetId]) {
              return;
            }

            // The edge appears in BOTH comments of each tasks
            // (original on one, the derived edge on the other),
            // so render both from a simulated board first;
            // the board is committed only after every linked write succeeds.
            const owner = board.tasks[ownerId];
            const assignments: Record<string, BoardRelation[]> = {
              [ownerId]: [
                ...(owner.relations || []).map((relation) => ({ type: relation.type, targetTaskId: relation.targetTaskId })),
                { type: storedType, targetTaskId: targetId },
              ],
            };
            const sim = withSimulatedRelations(board, assignments);
            const affected = Array.from(new Set([taskId, targetTaskId]));
            let ok = true;
            for (const affectedId of affected) {
              const written = await syncLinkedTaskToCode(board, affectedId, {
                relations: fullRelationLines(sim, affectedId),
              });
              if (!written) {ok = false;break;}
            }
            if (!ok) {
              vscode.window.showErrorMessage(t(CODE_SYNC_ERROR));
              return;
            }
            await DataManager.addTaskRelation(taskId, targetTaskId, relationType);
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "deleteTaskRelation": {
            // The webview sends the canonical owner (the task that stores the relation);
            // fall back to `taskId` for older messages.
            const ownerId = asString(message.ownerId) || asString(message.taskId);
            const relationId = asString(message.relationId);
            if (!ownerId || !relationId) {
              return;
            }
            const board = await DataManager.loadBoard();
            const owner = board?.tasks[ownerId];
            if (!board || !owner) {return;}
            const relation = (owner.relations || []).find((candidate) => candidate.id === relationId);
            if (!relation) {return;}
            const targetId = relation.targetTaskId;

            const assignments: Record<string, BoardRelation[]> = {
              [ownerId]: (owner.relations || [])
                .filter((candidate) => candidate.id !== relationId)
                .map((candidate) => ({ type: candidate.type, targetTaskId: candidate.targetTaskId })),
            };
            const sim = withSimulatedRelations(board, assignments);
            const affected = Array.from(new Set([ownerId, targetId]));
            let ok = true;
            for (const affectedId of affected) {
              const written = await syncLinkedTaskToCode(board, affectedId, {
                relations: fullRelationLines(sim, affectedId),
              });
              if (!written) {ok = false;break;}
            }
            if (!ok) {
              vscode.window.showErrorMessage(t(CODE_SYNC_ERROR));
              return;
            }
            await DataManager.deleteTaskRelation(ownerId, relationId);
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "updateTaskRelation": {
            // The webview sends the canonical owner (the task that stores the relation);
            // fall back to `taskId` for older messages.
            const ownerId = asString(message.ownerId) || asString(message.taskId);
            const relationId = asString(message.relationId);
            const newType = asRelationType(message.newType);
            const newTargetTaskId = asString(message.newTargetTaskId);
            if (!ownerId || !relationId || (!newType && !newTargetTaskId)) {
              return;
            }
            const board = await DataManager.loadBoard();
            const owner = board?.tasks[ownerId];
            if (!board || !owner) {return;}
            const relation = (owner.relations || []).find((candidate) => candidate.id === relationId);
            if (!relation) {return;}
            const oldTargetId = relation.targetTaskId;
            const nextType = newType ?? relation.type;
            const nextTargetId = newTargetTaskId ?? relation.targetTaskId;
            if (nextType === relation.type && nextTargetId === oldTargetId) {return;}
            if (nextTargetId === ownerId || !board.tasks[nextTargetId]) {return;}

            // The edge is rewritten in BOTH comments (owner and each target),
            // so render from a simulated board first;
            // the board is committed only after every linked write succeeds.
            const assignments: Record<string, BoardRelation[]> = {
              [ownerId]: (owner.relations || []).map((candidate) =>
                candidate.id === relationId
                  ? { type: nextType, targetTaskId: nextTargetId }
                  : { type: candidate.type, targetTaskId: candidate.targetTaskId },
              ),
            };
            const sim = withSimulatedRelations(board, assignments);
            const affected = Array.from(new Set([ownerId, oldTargetId, nextTargetId]));
            let ok = true;
            for (const affectedId of affected) {
              const written = await syncLinkedTaskToCode(board, affectedId, {
                relations: fullRelationLines(sim, affectedId),
              });
              if (!written) {ok = false;break;}
            }
            if (!ok) {
              vscode.window.showErrorMessage(t(CODE_SYNC_ERROR));
              return;
            }
            await DataManager.updateTaskRelation(ownerId, relationId, newType, newTargetTaskId);
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "resolveConflict": {
            const conflictId = asString(message.conflictId);
            const resolution = asResolution(message.resolution);
            if (!conflictId || !resolution) {
              return;
            }
            await DataManager.resolveConflict(conflictId, resolution);
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "syncBoard": {
            const result = await GitService.syncBoard();
            // A sync pulls the remote state, so there are no more pending updates.
            GitService.setRemotePending(false);
            if (result.success && result.hasConflicts) {
              const openConflicts = t("Open conflicts");
              const action = await vscode.window.showWarningMessage(
                t("Lynvo has synchronized the dashboard, but there are still conflicts to resolve."),
                openConflicts,
              );
              if (action === openConflicts) {
                this._panel.webview.postMessage({
                  command: "switchView",
                  view: "conflicts",
                });
              }
            } else if (result.success) {
              vscode.window.showInformationMessage(result.message);
            } else {
              vscode.window.showWarningMessage(result.message);
            }
            LynvoPanel.refreshData();
            return;
          }
          case "openCode": {
            const filePath = asString(message.filePath);
            if (!filePath || !isSafeWorkspaceRelativePath(filePath)) {
              return;
            }
            const folders = vscode.workspace.workspaceFolders;
            if (!folders || folders.length === 0) {
              return;
            }

            let lineNumber: number | undefined;
            const todoId = asString(message.todoId);
            if (todoId) {
              const index = await findMarkerLineIndex(filePath, todoId);
              if (index !== -1) {
                lineNumber = index + 1;
              }
            }
            if (lineNumber === undefined) {
              lineNumber = asNumber(message.lineStart);
            }
            if (lineNumber === undefined) {
              vscode.window.showWarningMessage(
                t("Lynvo could not locate the linked line in the file."),
              );
              return;
            }

            const fileUri = vscode.Uri.joinPath(folders[0].uri, filePath);
            const doc = await vscode.workspace.openTextDocument(fileUri);
            const editor = await vscode.window.showTextDocument(
              doc,
              vscode.ViewColumn.Beside,
            );
            const pos = new vscode.Position(Math.max(0, lineNumber - 1), 0);
            editor.selection = new vscode.Selection(pos, pos);
            editor.revealRange(
              new vscode.Range(pos, pos),
              vscode.TextEditorRevealType.InCenter,
            );
            return;
          }
          case "deleteTodoLine": {
            const taskId = asString(message.taskId);
            if (!taskId) {
              return;
            }
            const board = await DataManager.loadBoard();
            const task = board?.tasks[taskId];
            const todoId = task?.codeReference?.todoId;
            const filePath = task?.codeReference?.filePath;
            if (!todoId || !filePath || !isSafeWorkspaceRelativePath(filePath)) {
              vscode.window.showWarningMessage(
                t("This task is not linked to a Lynvo TODO marker."),
              );
              return;
            }
            const removeLabel = t("Remove");
            const confirm = await vscode.window.showWarningMessage(
              t("Remove the TODO line from {0}? The task stays on the board.", filePath),
              { modal: true },
              removeLabel,
            );
            if (confirm !== removeLabel) {
              return;
            }
            const deleted = await removeTodoCommentFromFile(filePath, todoId);
            if (!deleted) {
              vscode.window.showErrorMessage(
                t("Could not find the Lynvo TODO marker in the file."),
              );
              return;
            }
            // Keep the task on the board; just drop its code link so it stays tracked but untracked in code.
            await DataManager.clearTaskCodeReference(taskId);
            vscode.window.showInformationMessage(
              t("TODO line removed. Task kept on the board."),
            );
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "removeCodeRefsForColumn": {
            const colId = asString(message.colId);
            if (!colId) {
              return;
            }
            const board = await DataManager.loadBoard();
            if (!board) {
              return;
            }
            const targets = Object.values(board.tasks)
              .filter(
                (task) =>
                  task.status === colId &&
                  Boolean(task.codeReference?.todoId) &&
                  Boolean(task.codeReference?.filePath) &&
                  isSafeWorkspaceRelativePath(task.codeReference!.filePath!),
              )
              .map((task) => ({
                taskId: task.id,
                todoId: task.codeReference!.todoId!,
                filePath: task.codeReference!.filePath!,
              }));
            if (targets.length === 0) {
              vscode.window.showInformationMessage(
                t("No TODO comments to remove in this column."),
              );
              return;
            }
            const removeComments = t("Remove comments");
            const confirm = await vscode.window.showWarningMessage(
              t(
                "Remove the related TODO comments from code for the {0} task(s) listed in this column?",
                targets.length,
              ),
              { modal: true },
              removeComments,
            );
            if (confirm !== removeComments) {
              return;
            }
            let removed = 0;
            for (const target of targets) {
              const ok = await removeTodoCommentFromFile(
                target.filePath,
                target.todoId,
              );
              if (ok) {
                removed += 1;
              }
              await DataManager.clearTaskCodeReference(target.taskId);
            }
            vscode.window.showInformationMessage(
              removed === targets.length
                ? t("{0} TODO comment(s) removed from your code. Tasks kept on the board.", removed)
                : t("Removed {0} of {1} TODO comments. Some were already gone from the file.", removed, targets.length),
            );
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "relinkTodo": {
            if (!isInCodeEditingEnabled()) {
              vscode.window.showInformationMessage(
                t("In-code editing is disabled — the board and the code keep their own data."),
              );
              return;
            }
            const taskId = asString(message.taskId);
            if (!taskId) {
              return;
            }
            const board = await DataManager.loadBoard();
            const task = board?.tasks[taskId];
            const todoId = task?.codeReference?.todoId;
            const filePath = task?.codeReference?.filePath;
            if (!todoId || !filePath || !isSafeWorkspaceRelativePath(filePath)) {
              return;
            }
            const parsed = await readTodoComment(filePath, todoId);
            if (!parsed) {
              vscode.window.showErrorMessage(
                t("Could not find the linked TODO comment in the code."),
              );
              return;
            }
            // Title and Description from the code comment.
            await DataManager.updateTaskText(taskId, parsed.title, parsed.description);
            // Checklist: make the board match what the code currently holds.
            // NOTE: the code is the source of truth for a re-sync.
            const checklistDiff = diffChecklist(task.checklist || [], parsed.checklist);
            for (const id of checklistDiff.removed) {
              await DataManager.deleteChecklistItem(taskId, id);
            }
            for (const item of checklistDiff.added) {
              await DataManager.addChecklistItem(taskId, item.text, item.done);
            }
            // Relations: reconcile the task's FULL relation set (own + derived `blocks`)
            // against the code, using canonical edge keys so that a `blocks` edge
            // (stored on the other task as `blocked-by`) is handled correctly
            // in both directions. Unresolvable targets are skipped (no task).
            const codeRelations: BoardRelation[] = parsed.relations
              .map((relation) => {
                const resolved = resolveRelationTarget(board!, relation.target);
                return resolved
                  ? { type: relation.type, targetTaskId: resolved.taskId }
                  : undefined;
              })
              .filter((relation): relation is BoardRelation => relation !== undefined);

            // Reconcile the board to the code's full relation set.
            const plan = planRelationChanges(board!, taskId, codeRelations);
            for (const subtractive of plan.edgeToRemove) {
              await DataManager.deleteTaskRelation(subtractive.ownerId, subtractive.relationId);
            }
            for (const additive of plan.edgeToAdd) {
              await DataManager.addTaskRelation(taskId, additive.targetTaskId, additive.type);
            }

            // Assignee: make the board match what the code currently holds.
            // The code is the source of truth for a re-sync.
            const boardForAssignee = await DataManager.loadBoard();
            const currentAssigneeId = boardForAssignee?.tasks[taskId]?.assigneeId;
            if (parsed.assignee === undefined) {
              if (currentAssigneeId) {
                await DataManager.assignTask(taskId, undefined);
              }
            } else {
              const resolvedIdentity = resolveIdentityRef(boardForAssignee!, parsed.assignee);
              if (resolvedIdentity && resolvedIdentity.id !== currentAssigneeId) {
                await DataManager.assignTask(taskId, resolvedIdentity.id);
              }
              // Unresolvable: leave the board unchanged (stays diverged, user can fix the code).
            }

            // `blocks`/`blocked-by` are reciprocal and render on BOTH comments,
            // so we refresh the counterpart tasks' in-code comments to match the board.
            const counterpartsIds = findChangedCounterpartIds(plan);
            if (counterpartsIds.size > 0) {
              const freshBoard = await DataManager.loadBoard();
              if (freshBoard) {
                for (const id of counterpartsIds) {
                  if (!freshBoard.tasks[id]) {continue;}
                  await syncLinkedTaskToCode(freshBoard, id, {
                    relations: fullRelationLines(freshBoard, id),
                  });
                }
              }
            }

            vscode.window.showInformationMessage(t("Task re-synced from code."));
            LynvoPanel.refreshDataAndScheduleSync();
            return;
          }
          case "convertBrokenTask": {
            const taskId = asString(message.taskId);
            if (!taskId) {
              return;
            }
            const confirm = t("Convert to normal task");
            const action = await vscode.window.showWarningMessage(
              t("The code linked to this task could not be found (file deleted/renamed, or the marker removed). Convert this promoted task to a normal task? The link will be removed."),
              { modal: true },
              confirm,
            );
            if (action === confirm) {
              await DataManager.clearTaskCodeReference(taskId);
              LynvoPanel.refreshDataAndScheduleSync();
            }
            return;
          }
        }
      },
      undefined,
      this._disposables,
    );
  }

  private _getWebviewContent(
    webview: vscode.Webview,
    extensionUri: vscode.Uri,
  ) {
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(extensionUri, "dist", "webview.js"),
    );
    const nonce = getNonce();
    // Seed the webview with the merged l10n bundle (English base + locale).
    // The `<` escape keeps the JSON safe inside the inline <script> tag.
    const bundle = JSON.stringify(getWebviewBundle()).replace(/</g, "\\u003c");
    const csp = [
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      "style-src 'unsafe-inline'",
      "img-src data: https:",
      "font-src data:",
    ].join("; ");
    return `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><style>
            body { overflow-x: hidden; font-family: var(--vscode-font-family); }
            .icon-btn { cursor: pointer; opacity: 0.7; background: transparent; border: none; color: var(--vscode-foreground); font-size: 14px; }
            .icon-btn:hover { opacity: 1; }
            .icon-btn.delete:hover { color: var(--vscode-errorForeground); }
            input, textarea, select { background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border); border-radius: 4px; }
            button { border-radius: 4px; }
            input[type="color"] { -webkit-appearance: none; border: none; width: 25px; height: 25px; cursor: pointer; padding: 0; background: transparent; }
            input[type="color"]::-webkit-color-swatch-wrapper { padding: 0; }
            input[type="color"]::-webkit-color-swatch { border: 1px solid var(--vscode-widget-border); border-radius: 4px; }
        </style></head><body><div id="root"></div><script nonce="${nonce}">window.__LYNVO_I18N__ = ${bundle};</script><script nonce="${nonce}" src="${scriptUri}"></script></body></html>`;
  }
}

function getNonce() {
  let t = "";
  const p = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  for (let i = 0; i < 32; i++) {
    t += p.charAt(Math.floor(Math.random() * p.length));
  }
  return t;
}
