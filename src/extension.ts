import * as vscode from "vscode";
import { LynvoLog } from "./logging";
import { AuthProvider } from "./providers/AuthProvider";
import { LynvoPanel } from "./providers/LynvoPanel";
import { DataManager } from "./providers/DataManager";
import { LynvoMenuProvider } from "./providers/LynvoMenuProvider";
import { GitService } from "./providers/GitService";
import { SkillInstaller } from "./providers/SkillInstaller";
import { CodeReference, DEFAULT_PRIORITY, LynvoIdentity, LynvoTaskView } from "./types";
import {
  buildPromotedComment,
  formatAssigneeRef,
  generateTodoId,
  isTodoCommentLine,
  lineHasMarker,
  parseTodoSelection,
  resolveIdentityRef,
  resolveRelationTarget,
  getTodoCommentEndIndex,
  saveDocument,
  withFileLock,
  TODO_KEYWORDS,
} from "./providers/TodoTracker";
import type { TodoBodyRelation, TodoCommentPayload } from "./providers/TodoTracker";
import {
  getAvailableLanguages,
  getLanguageDisplayName,
  initL10n,
  setLanguage,
  t,
} from "./l10n";

function selectionContainsTodo(editor: vscode.TextEditor | undefined): boolean {
  if (!editor || editor.selection.isEmpty) {
    return false;
  }
  const startLine = editor.selection.start.line;
  const endLine = editor.selection.end.line;
  for (let i = startLine; i <= endLine; i++) {
    if (isTodoCommentLine(editor.document.lineAt(i).text)) {
      return true;
    }
  }
  return false;
}

function updatePromoteTodoContext(): void {
  const has = selectionContainsTodo(vscode.window.activeTextEditor);
  void vscode.commands.executeCommand("setContext", "lynvo.selectionHasTodo", has);
}

async function createTask(
   title: string,
   description: string,
   columnId: string | undefined,
   codeRef?: CodeReference
): Promise<void> {
   await DataManager.createTask(title.trim(), description, columnId, [], codeRef);
   vscode.window.showInformationMessage(t("Task created in Lynvo."));
   LynvoPanel.refreshData();
   GitService.scheduleBoardSync();
}

/**
 * Promote the selected source lines that contain a TODO keyword (TODO/IDEA/FIXME)
 * into Lynvo tasks. Each such line gets a unique marker token appended to it, and a
 * task is created that links to the file via that marker (robust to later edits).
 */
async function promoteTodo(): Promise<void> {
   const editor = vscode.window.activeTextEditor;
   if (!editor) {
     vscode.window.showErrorMessage(t("No file is currently open."));
     return;
   }
   if (!vscode.workspace.getWorkspaceFolder(editor.document.uri)) {
     vscode.window.showErrorMessage(
       t("Lynvo can only promote TODOs in files inside the workspace."),
     );
     return;
   }
   if (editor.selection.isEmpty) {
     vscode.window.showErrorMessage(t("Select at least 1 In-Code Task to be promoted to a Board Task"));
     return;
   }

   const startLine = editor.selection.start.line;
   const endLine = editor.selection.end.line;

   type TodoLine = { lineIndex: number; text: string };
   const candidates: TodoLine[] = [];
   for (let i = startLine; i <= endLine; i++) {
     const text = editor.document.lineAt(i).text;
     if (isTodoCommentLine(text)) {
       candidates.push({ lineIndex: i, text });
     }
   }

   if (candidates.length === 0) {
     vscode.window.showErrorMessage(
       t("No {0} comment found in the selection.", TODO_KEYWORDS.join("/")),
     );
     return;
   }

   const alreadyTracked = candidates.filter((candidate) => lineHasMarker(candidate.text));
   if (alreadyTracked.length > 0) {
     vscode.window.showErrorMessage(
       t("Selection already contains Lynvo-tracked TODO(s). Use 'Lynvo: Remove tracking' first."),
     );
     return;
   }

   const filePath = vscode.workspace.asRelativePath(editor.document.uri);
   const docLines = editor.document.getText().split("\n");
   const board = (await DataManager.loadBoard()) || { version: "", columns: {}, tasks: {} };

   // Parse each candidate's full comment (title, description, checklist, relations).
   type PreparedTodo = {
     lineIndex: number;
     todoId: string;
     payload: TodoCommentPayload;
     resolvedRelations: TodoBodyRelation[];
     resolvedAssignee?: LynvoIdentity;
   };
   const prepared: PreparedTodo[] = candidates.map((candidate) => ({
     lineIndex: candidate.lineIndex,
     todoId: generateTodoId(),
     payload: parseTodoSelection(docLines, candidate.lineIndex),
     resolvedRelations: [],
   }));

   // Reject duplicate task titles (case-insensitive), both against existing
   // board tasks and against the other titles being created in this batch.
   // Titles must stay unique so a later task can reference an earlier one by title.
   const seenTitles = new Set<string>(
     Object.values(board.tasks).map((task) => task.title.trim().toLowerCase()),
   );
   const duplicateTitles: string[] = [];
   for (const item of prepared) {
     const lowered = item.payload.title.trim().toLowerCase();
     if (seenTitles.has(lowered)) {
       duplicateTitles.push(item.payload.title);
     }
     seenTitles.add(lowered);
   }
   if (duplicateTitles.length > 0) {
     vscode.window.showErrorMessage(
       t('A task named "{0}" already exists. Task names must be unique.', duplicateTitles.join(", ")),
     );
     return;
   }

   // In-order pass: promote the selection of tasks from top to bottom
   // so that a task may reference a task listed ABOVE it in the batch.
   // We do not allow a task to reference one that is listed below it,
   // in order to keep things simple and prevent circular dependency
   // (a forward reference simply fails).
   // Each resolvable task is created now (to learn its id)
   // and registered by title; its marker is written in the batch below.
   const registry = new Map<string, { taskId: string; title: string }>();
   const resolveInBatch = (target: string): { taskId: string; title: string } | undefined => {
     const text = target.trim();
     const titleMatch = text.match(/\{(.+)\}/);
     const titleText = (titleMatch ? titleMatch[1] : text).trim().toLowerCase();
     return registry.get(titleText);
   };
   const created: PreparedTodo[] = [];
   // Stores metadata about tasks skipped due to failing to resolve a target.
   const skipped: Array<{ title: string; target: string; reason: "relation" | "identity"; note?: string }> = [];
   for (const item of prepared) {
     // A task takes at most one assignee; several `[@]` lines are rejected outright.
     if (item.payload.assigneeMultiple) {
       skipped.push({ title: item.payload.title, target: "", reason: "identity", note: "multiple assignees" });
       continue;
     }
     // Resolve the optional `[@]` assignee against the board's identities;
     // an unresolvable reference stops the promotion (so the user can fix the code).
     if (item.payload.assignee !== undefined) {
       const assignee = resolveIdentityRef(board, item.payload.assignee);
       if (!assignee) {
         skipped.push({ title: item.payload.title, target: item.payload.assignee, reason: "identity" });
         continue;
       }
       item.resolvedAssignee = assignee;
     }
     // Resolve each relation against existing board tasks, then this batch's earlier tasks.
     let unresolvedTarget: string | undefined;
     const resolvedRelations: TodoBodyRelation[] = [];
     for (const relation of item.payload.relations) {
       const target = resolveRelationTarget(board, relation.target) || resolveInBatch(relation.target);
       if (!target) {
         unresolvedTarget = relation.target;
         break;
       }
       // The task id is the reliable link; the {Title} is cosmetic.
       resolvedRelations.push({ type: relation.type, target: `${target.taskId} {${target.title}}` });
     }
     if (unresolvedTarget !== undefined) {
       skipped.push({ title: item.payload.title, target: unresolvedTarget, reason: "relation" });
       continue;
     }
     const newId = await DataManager.createTask(
       item.payload.title,
       item.payload.description,
       undefined,
       [],
       { filePath, todoId: item.todoId },
       DEFAULT_PRIORITY,
       undefined,
       item.payload.checklist,
       resolvedRelations.map((relation) => ({
         type: relation.type,
         targetTaskId: relation.target.split(" ")[0],
       })),
       item.resolvedAssignee?.id,
     );
     registry.set(item.payload.title.trim().toLowerCase(), { taskId: newId, title: item.payload.title });
     item.resolvedRelations = resolvedRelations;
     created.push(item);
   }

   const skippedDetails = skipped
     .map((entry) => {
       if (entry.reason === "identity") {
         if (entry.note) {
           return `"${entry.title}" -> ${entry.note}`;
         }
         return `"${entry.title}" -> identity ${entry.target} not found`;
       }
       return `"${entry.title}" -> ${entry.target}`;
     })
     .join(", ");
   const hasIdentitySkip = skipped.some((entry) => entry.reason === "identity");
   if (created.length === 0) {
     vscode.window.showErrorMessage(
        `${t("Could not promote any TODO: {0}.", skippedDetails)}`
        + `${ hasIdentitySkip ? "" : t("A task can only reference tasks listed above it.")}`,
     );
     return;
   }

   // Rebuild each created comment (title + marker + body) and replace the old span.
   // Process bottom-up so earlier line indices stay valid.
   // The write is serialized per file so it never interleaves with
   // other Lynvo file edits (e.g. rapid successive promotes),
   // avoiding lost updates and the "content of the file is newer" save conflict.
   const applied = await withFileLock(filePath, async () => {
     const edit = new vscode.WorkspaceEdit();
     const ordered = created.slice().sort((a, b) => b.lineIndex - a.lineIndex);
     for (const item of ordered) {
       const startLine = editor.document.lineAt(item.lineIndex);
       const endIndex = getTodoCommentEndIndex(docLines, item.lineIndex);
       const endLine = editor.document.lineAt(endIndex);
       const range = new vscode.Range(startLine.range.start, endLine.range.end);
       const newLines = buildPromotedComment(
         docLines,
         item.lineIndex,
         item.todoId,
         {
           title: item.payload.title,
           description: item.payload.description,
           checklist: item.payload.checklist,
           relations: item.resolvedRelations,
           assignee: item.resolvedAssignee ? formatAssigneeRef(item.resolvedAssignee) : undefined,
         },
       );
       edit.replace(editor.document.uri, range, newLines.join("\n"));
     }
     const ok = await vscode.workspace.applyEdit(edit);
     if (!ok) {
       return false;
     }
     // Guarded save : a hung/failed save must not block the promote flow.
     await saveDocument(editor.document);
     return true;
   });
   if (!applied) {
     vscode.window.showErrorMessage(t("Lynvo could not update the file."));
     return;
   }

   // Refresh the in-code comments of every task involved in a
   // relation edge that touches a just-created task.
   // A promoted `[!]`/`[|]`/`[&]`/`[=]` line stores a canonical edge,
   // but the referenced counterpart task's comment was not re-rendered
   // when it was promoted - we do it now so that both halves of a
   // `blocks`/`blocked-by` edge render, and the promoted task stays synchronized.
   {
     const finalBoard =
       (await DataManager.loadBoard()) || { version: "", columns: {}, tasks: {} };
     const todoIds = new Set(created.map((item) => item.todoId));
     const createdIds = new Set<string>();
     for (const task of Object.values(finalBoard.tasks)) {
       if (task.codeReference?.todoId && todoIds.has(task.codeReference.todoId)) {
         createdIds.add(task.id);
       }
     }
     const toRefresh = new Set<string>(createdIds);
     for (const task of Object.values(finalBoard.tasks)) {
       for (const relation of task.relations || []) {
         if (createdIds.has(task.id) || createdIds.has(relation.targetTaskId)) {
           toRefresh.add(task.id);
           toRefresh.add(relation.targetTaskId);
         }
       }
     }
     await LynvoPanel.refreshLinkedTaskRelations([...toRefresh]);
   }

   const total = prepared.length;
   if (created.length === total) {
     vscode.window.showInformationMessage(t("{0} TODO(s) promoted to Lynvo tasks.", created.length));
   } else {
     vscode.window.showWarningMessage(
       `${t("Promoted {0} of {1} TODO(s). Skipped reasons : {2}.", created.length, total, skippedDetails)}`
        + `${ hasIdentitySkip ? "" : t("A task can only reference tasks listed above it.")}`,
    );
   }
   LynvoPanel.refreshData();
   GitService.scheduleBoardSync();
}

async function quickCreateTask(): Promise<void> {
   const board = await DataManager.loadBoard();
   if (!board) {
     vscode.window.showWarningMessage(
       t("Lynvo board not found. Open a project folder first."),
     );
     return;
   }

   const title = await vscode.window.showInputBox({
     prompt: t("Task title"),
     validateInput: (value) =>
       value.trim().length === 0 ? t("Title cannot be empty.") : null,
   });
   if (!title) {return;}

   // Task titles are unique: reject a duplicate (case-insensitive).
   if (DataManager.hasTaskWithTitle(board, title)) {
     vscode.window.showErrorMessage(
       t('A task named "{0}" already exists. Task names must be unique.', title.trim()),
     );
     return;
   }

   const description =
     (await vscode.window.showInputBox({
       prompt: t("Description (optional)"),
       placeHolder: t("Brief context for the task..."),
     })) || "";

   const sortedColumns = Object.values(board.columns).sort(
     (a, b) => a.position - b.position,
   );

   const selectedColumn = await vscode.window.showQuickPick(
     sortedColumns.map((column) => ({
       label: column.title,
       description: column.id,
       columnId: column.id,
     })),
     {
       title: t("Select initial column"),
       placeHolder: t("Which column should the task start in?"),
     },
   );

   if (!selectedColumn) {return;}

   await createTask(title.trim(), description, selectedColumn.columnId);
}

export function activate(context: vscode.ExtensionContext) {
  // Load the l10n bundle first so every user-facing string resolves to the
  // active VS Code language (falls back to English if the bundle is missing).
  initL10n();

  // Register the GitLab OAuth2 PKCE authentication provider.
  AuthProvider.registerGitLab(context);

  const lynvoMenuProvider = new LynvoMenuProvider();
  const treeDataRegistration = vscode.window.registerTreeDataProvider(
    "lynvo.sidebarMenu",
    lynvoMenuProvider,
  );

  // Restore the per-machine "current identity" pointer, used for signing
  // createdBy and lastModifiedBy; and wire up its persistence to workspace state.
  DataManager.setActiveIdentityId(context.workspaceState.get<string>("lynvo.activeIdentityId"));
  LynvoPanel.setIdentityPersistence(async (id) => {
    await context.workspaceState.update("lynvo.activeIdentityId", id);
  });

  // Restore the per-user task card display view (collapsed | normal | full)
  // and wire up its persistence to the workspace state.
  LynvoPanel.setInitialTaskView(context.workspaceState.get<LynvoTaskView>("lynvo.taskView"));
  LynvoPanel.setTaskViewPersistence(async (view) => {
    await context.workspaceState.update("lynvo.taskView", view);
  });

  let refreshTimer: NodeJS.Timeout | undefined;
  const schedulePanelRefresh = () => {
    if (refreshTimer) {
      clearTimeout(refreshTimer);
    }
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      LynvoPanel.refreshData();
    }, 250);
  };
  const boardWatcher = vscode.workspace.createFileSystemWatcher(
    "**/.vscode/lynvo/**/*.json",
  );
  boardWatcher.onDidChange(schedulePanelRefresh, null, context.subscriptions);
  boardWatcher.onDidCreate(schedulePanelRefresh, null, context.subscriptions);
  boardWatcher.onDidDelete(schedulePanelRefresh, null, context.subscriptions);

  // Keep the "Promote TODO" context-menu item visible only while the active
  // selection contains a known TODO keyword.
  const refreshPromoteContext = () => updatePromoteTodoContext();
  vscode.window.onDidChangeTextEditorSelection(
    refreshPromoteContext,
    null,
    context.subscriptions,
  );
  vscode.window.onDidChangeActiveTextEditor(
    refreshPromoteContext,
    null,
    context.subscriptions,
  );
  updatePromoteTodoContext();

  // Provide an early signal if there are remote updates available to pull.
  GitService.checkForRemoteChanges()
    .then((pending) => LynvoPanel.postRemotePending(pending))
    .catch(() => {});

  // Order matters:
  // the migration prompt and the schema-compat check
  // is decided based on the RAW persisted schema version,
  // but any board Save will stamp that version up to this extension's (hiding an older major).
  // So we capture the raw version FIRST, then run everything sequentially,
  // and only start the presence ping (a board Save) after the board is initialized.
  //  1. Capture the raw persisted schema version.
  //  2. One-time older-schema migration (e.g. 2.x -> 3.x):
  //     a modal prompt is shown only when the stored major is OLDER than this extension.
  //     Accepting rewrites stored `blocks` into reciprocal `blocked-by`.
  //  3. Non-blocking warning if the persisted major still differs.
  //  4. Initialize the board (creates/stamps it as needed).
  //  5. Presence ping (last, so it never stamps the version before step 1).
  void (async () => {
    const persistedSchema = await DataManager.readPersistedVersion().catch(() => null);
    await DataManager.promptAndMigrateIfNeeded(persistedSchema).catch((err) =>
      LynvoLog.error("Lynvo Migration Prompt Error:", err),
    );
    await DataManager.checkSchemaCompatibility().catch((err) =>
      LynvoLog.error("Lynvo Schema Check Error:", err),
    );
    await DataManager.initializeBoard().catch((err) =>
      LynvoLog.error("Lynvo Init Error:", err),
    );
    await DataManager.updateUserPresence().catch((err) =>
      LynvoLog.error("Lynvo Presence Error:", err),
    );
  })();

  SkillInstaller.installAll(context.extensionUri, context, { silent: true }).then(
    (result) => {
      if (result.installed.length > 0) {
        LynvoLog.log(`Lynvo: skills installed → ${result.installed.join(", ")}`);
      }
      if (result.errors.length > 0) {
        LynvoLog.warn(`Lynvo: skill install errors → ${result.errors.join(", ")}`);
      }
    },
  ).catch((err) => LynvoLog.error("Lynvo Skill Install Error:", err));

  context.subscriptions.push(treeDataRegistration);
  context.subscriptions.push(boardWatcher);
  const autoSyncInterval = setInterval(async () => {
    await DataManager.updateUserPresence().catch((err) =>
      LynvoLog.error("Lynvo Presence Error:", err),
    );
    // Periodically check for remote updates to pull (detection only, no push).
    const remotePending = await GitService.checkForRemoteChanges();
    LynvoPanel.postRemotePending(remotePending);
    // Push local changes only when there are pending local changes.
    const board = await DataManager.loadBoard();
    if (!board || !board.sync?.pendingChanges) {
      return;
    }
    const result = await GitService.syncBoard();
    if (result.success) {
      GitService.setRemotePending(false);
      await LynvoPanel.refreshData();
      if (result.hasConflicts) {
        const openConflicts = t("Open conflicts");
        vscode.window.showWarningMessage(
          t("Lynvo detected sync conflicts. Open the Conflict Center to resolve them."),
          openConflicts,
        ).then((action) => {
          if (action === openConflicts) {
            LynvoPanel.render(context.extensionUri, "conflicts");
          }
        });
        return;
      }
      if (result.remoteChanged) {
        vscode.window.showInformationMessage(
          t("Lynvo detected team changes and updated the board."),
        );
      }
    } else {
      LynvoLog.warn(`Lynvo periodic sync skipped: ${result.message}`);
    }
  }, 120000);

  context.subscriptions.push({
    dispose: () => {
      if (refreshTimer) {
        clearTimeout(refreshTimer);
        refreshTimer = undefined;
      }
      clearInterval(autoSyncInterval);
      GitService.cancelScheduledSync();
    },
  });

  context.subscriptions.push(
    vscode.commands.registerCommand("lynvo.openIdentities", () => {
      LynvoPanel.render(context.extensionUri, "identities");
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("lynvo.setIdentity", async () => {
      const board = await DataManager.loadBoard();
      const identities = Object.values(board?.identities || {});
      if (identities.length === 0) {
        vscode.window.showInformationMessage(t("No identities yet. Use 'Lynvo: Create Identity' to create one."));
        return;
      }
      const options = identities
        .sort((a, b) => a.displayName.localeCompare(b.displayName))
        .map((identity) => ({
          id: identity.id,
          label: identity.displayName,
          description: `${identity.source}:${identity.sourceId}`,
        }));
      const selected = await vscode.window.showQuickPick(options, {
        title: t("Set Identity"),
        placeHolder: t("Choose the identity that signs your changes"),
      });
      if (!selected) {return;}
      DataManager.setActiveIdentityId(selected.id);
      await context.workspaceState.update("lynvo.activeIdentityId", selected.id);
      const identity = board?.identities?.[selected.id];
      vscode.window.showInformationMessage(
        t("Signing as \"{0}\".", identity?.displayName || selected.label),
      );
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("lynvo.createIdentity", async () => {
      // 1: Choose the identity source.
      const source = await vscode.window.showQuickPick(
        [
          { id: "github", label: "GitHub" },
          { id: "gitlab", label: "GitLab" },
          { id: "local", label: t("Local (type a name)") },
        ],
        { title: t("Create Identity"), placeHolder: t("Choose identity source") },
      );
      if (!source) {return;}

      let displayName = "";
      let sourceId = "";

      switch (source.id) {
        case "github": {
          // Use the GitHub auth session to pre-fill name and handle.
          const user = await AuthProvider.getGitHubUser({ createIfNone: true });
          if (!user) {return;}
          displayName = user.label;
          sourceId = user.id;
          break;
        }

        case "gitlab": {
          // Use the GitLab auth session to pre-fill name and handle.
          const user = await AuthProvider.getGitLabUser({ createIfNone: true });
          if (!user) {return;}
          displayName = user.label;
          sourceId = user.id;
          break;
        }

        case "local": {
          // Local identity: ask for display name, then a source ID.
          const name = await vscode.window.showInputBox({
            title: t("Create Identity"),
            prompt: t("Display name (shown on the board)"),
            placeHolder: "e.g. John, Agent, …",
            validateInput: (value) => {
              if (!value.trim()) {return t("Display name cannot be empty.");}
              if (value.trim().toLowerCase() === "unassigned") {
                return t("Display name \"Unassigned\" is reserved.");
              }
              return undefined;
            },
          });
          if (!name) {return;}
          displayName = name.trim();

          const sid = await vscode.window.showInputBox({
            title: t("Create Identity"),
            prompt: t("Source ID (try to be unique for cross-referencing with other projects)"),
            placeHolder: "e.g. acme, agent-48, …",
            validateInput: (value) => {
              if (!value.trim()) {return t("Source ID cannot be empty.");}
              return undefined;
            },
          });
          if (!sid) {return;}
          sourceId = sid.trim();
          break;
        }

        default:
          break;
      }

      // 2. Validate against existing identities (duplicate check within the chosen domain).
      const board = await DataManager.loadBoard();
      const identities = board?.identities || {};
      const error = DataManager.validateDisplayName(displayName, identities, undefined, sourceId);
      if (error) {
        vscode.window.showErrorMessage(error);
        return;
      }

      // 3. Create the identity (the user can make it current via "Lynvo: Set Identity").
      const identity = await DataManager.createIdentity(
        displayName,
        source.id,
        sourceId,
      );
      vscode.window.showInformationMessage(
        t("Created identity \"{0}\". Use \"Lynvo: Set Identity\" to make it current.", identity.displayName),
      );
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("lynvo.setLanguage", async () => {
      // Languages are auto-detected from the bundle files in localization folder;
      // display names come from the language code itself (no hardcoded map).
      const options: Array<{ id: string; label: string }> = [
        { id: "auto", label: t("Follow VS Code language") },
        ...getAvailableLanguages().map((code) => ({
          id: code,
          label: getLanguageDisplayName(code),
        })),
      ];
      const selected = await vscode.window.showQuickPick(options, {
        title: t("Select interface language"),
        placeHolder: t("Choose the language for the Lynvo interface"),
      });
      if (!selected) {
        return;
      }
      await vscode.workspace
        .getConfiguration("lynvo")
        .update("language", selected.id, vscode.ConfigurationTarget.Global);
      // Re-apply the bundle everywhere: host, sidebar menu, and open webview.
      setLanguage(selected.id);
      lynvoMenuProvider.refresh();
      LynvoPanel.applyLanguage();
      if (selected.id === "auto") {
        vscode.window.showInformationMessage(t("Lynvo follows the VS Code language."));
      } else {
        vscode.window.showInformationMessage(t("Language set to {0}.", selected.label));
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("lynvo.showSettings", () => {
      // Opens VS Code's built-in settings panel scoped to this extension
      // (the "@ext:" query matches the extension id exactly).
      void vscode.commands.executeCommand(
        "workbench.action.openSettings",
        `@ext:${context.extension.id}`,
      );
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("lynvo.clearActivities", async () => {
      await LynvoPanel.clearActivities();
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("lynvo.openBoard", () => {
      LynvoPanel.render(context.extensionUri, "board");
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("lynvo.openInsights", () => {
      LynvoPanel.render(context.extensionUri, "insights");
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("lynvo.openTable", () => {
      LynvoPanel.render(context.extensionUri, "table");
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("lynvo.openMap", () => {
      LynvoPanel.render(context.extensionUri, "map");
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("lynvo.openCalendar", () => {
      LynvoPanel.render(context.extensionUri, "calendar");
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("lynvo.openEisenhower", () => {
      LynvoPanel.render(context.extensionUri, "eisenhower");
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("lynvo.openActivity", () => {
      LynvoPanel.render(context.extensionUri, "activity");
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("lynvo.openConflicts", () => {
      LynvoPanel.render(context.extensionUri, "conflicts");
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("lynvo.openLabels", () => {
      LynvoPanel.render(context.extensionUri, "labels");
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("lynvo.syncBoard", async () => {
      const result = await GitService.syncBoard();
      if (result.success && result.hasConflicts) {
        const openConflicts = t("Open conflicts");
        const action = await vscode.window.showWarningMessage(
          t("Lynvo synced the board, but there are conflicts to resolve."),
          openConflicts,
        );
        if (action === openConflicts) {
          LynvoPanel.render(context.extensionUri, "conflicts");
        }
      } else if (result.success) {
        vscode.window.showInformationMessage(result.message);
      } else {
        vscode.window.showWarningMessage(result.message);
      }
      LynvoPanel.refreshData();
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("lynvo.quickCreateTask", async () => {
      await quickCreateTask();
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("lynvo.promoteTodo", async () => {
      await promoteTodo();
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("lynvo.installSkills", async () => {
      const result = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: t("Lynvo: Installing agent skills..."),
          cancellable: false,
        },
        () => SkillInstaller.installAll(context.extensionUri, context, { force: true }),
      );

      const messages: string[] = [];
      if (result.installed.length > 0) {
        messages.push(t("Installed: {0} location(s)", result.installed.length));
      }
      if (result.skipped.length > 0) {
        messages.push(t("Skipped: {0} location(s)", result.skipped.length));
      }
      if (result.errors.length > 0) {
        messages.push(t("Errors: {0}", result.errors.join("; ")));
      }

      if (messages.length === 0) {
        vscode.window.showInformationMessage(t("Lynvo skills are already up to date."));
      } else {
        const detail = messages.join("\n");
        if (result.errors.length > 0) {
          vscode.window.showWarningMessage(detail);
        } else {
          vscode.window.showInformationMessage(detail);
        }
      }
    }),
  );

  // While the board is open,
  // react to edits in a linked source file (using the live, possibly-unsaved buffer)
  // so the chain-link state stays current.
  context.subscriptions.push(
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (!LynvoPanel.currentPanel) {return;}
      const folder = vscode.workspace.getWorkspaceFolder(event.document.uri);
      if (!folder) {return;}
      const rel = vscode.workspace.asRelativePath(event.document.uri, false);
      LynvoPanel.scheduleCodeLinkStateRefresh(rel);
    }),
  );

  // Toggling "Enable In-Code Editing" switches the chain-link meaning on the
  // Task View (propagating vs. link-only) and the divergence tracking,
  // so recompute the code-link states and push the new flag to the webview.
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration("lynvo.enableInCodeEditing")) {return;}
      if (!LynvoPanel.currentPanel) {return;}
      void LynvoPanel.refreshData();
    }),
  );

  // Refresh the Board immediately when a Panel is enabled or disabled.
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration("lynvo.visiblePanels")) {return;}
      if (!LynvoPanel.currentPanel) {return;}
      void LynvoPanel.refreshData();
    }),
  );

  // Refresh the interface to be in the selected language.
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration("lynvo.language")) {return;}
      // Re-point the runtime language from the setting first:
      // applyLanguage() re-pushes only the host's current bundle
      // to the menu and webview, so without this the stale bundle
      // would be re-sent and the change would appear to do nothing.
      setLanguage(vscode.workspace.getConfiguration("lynvo").get<string>("language") || "auto");
      if (!LynvoPanel.currentPanel) {return;}
      lynvoMenuProvider.refresh();
      LynvoPanel.applyLanguage();
    }),
  );
}

export function deactivate() {}
