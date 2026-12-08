import * as React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { getWebviewLanguage, setWebviewLanguage, t } from "./i18n";
import type { l10nJsonFormat } from "@vscode/l10n";
import {
  ALL_TRADE_SKILL,
  DEFAULT_PRIORITY,
  LYNVO_PANELS,
  LYNVO_PANELS_ID,
  LYNVO_PANELS_VISIBLE_FALLBACK,
  PRIORITY_NAMES_ORDERED,
  LynvoActivity,
  LynvoBoard,
  LynvoColumn,
  LynvoIdentity,
  LynvoLabel,
  LynvoTask,
  LynvoTaskRelationType,
  LynvoTaskView,
} from "../types";
import type { LynvoView, Priority } from "../types";
import { fullRelationsForTask, hasRelationBetween, relationEdgeKey } from "../relationModel";
import { renderToStaticMarkup } from "react-dom/server";

type WebviewOutboundMessage =
  | { command: "requestData" }
  | { command: "syncBoard" }
  | { command: "switchTaskView"; view: LynvoTaskView }
  | { command: "updateTaskStatus"; taskId: string; newStatus: string }
  | {
      command: "reorderTasks";
      updates: Array<{
        id: string;
        status: string;
        position: number;
        isDraggedTask?: boolean;
      }>;
    }
  | {
      command: "createTask";
      title: string;
      description: string;
      targetColId: string;
      labelIds: string[];
      priority: Priority;
      dueDate?: number;
      assigneeId?: string;
    }
  | {
      command: "editTask";
      taskId: string;
      title: string;
      description: string;
      labelIds: string[];
      priority: Priority;
      dueDate?: number;
      // Full desired checklist and relations (existing keep their id, new have none).
      checklist?: Array<{ id?: string; text: string; done: boolean }>;
      relations?: Array<{ type: LynvoTaskRelationType; targetTaskId: string }>;
    }
  | { command: "deleteTask"; taskId: string }
  | { command: "copyTaskId"; taskId: string; title: string }
  | { command: "addChecklistItem"; taskId: string; text: string }
  | { command: "updateChecklistItem"; taskId: string; itemId: string; text?: string; done?: boolean }
  | { command: "deleteChecklistItem"; taskId: string; itemId: string }
  | {
      command: "addTaskRelation";
      taskId: string;
      targetTaskId: string;
      relationType: LynvoTaskRelationType;
    }
  | { command: "deleteTaskRelation"; ownerId: string; relationId: string }
  | {
      command: "updateTaskRelation";
      ownerId: string;
      taskId: string;
      relationId: string;
      newType?: LynvoTaskRelationType;
      newTargetTaskId?: string;
    }
  | { command: "createColumn"; title: string; color: string }
  | { command: "editColumn"; colId: string; title: string; color: string }
  | { command: "deleteColumn"; colId: string }
  | { command: "clearColumnTasks"; colId: string }
  | { command: "clearActivities" }
  | { command: "reorderColumns"; updates: Array<{ id: string; position: number }> }
  | { command: "createLabel"; name: string; color: string }
  | { command: "updateLabel"; labelId: string; name: string; color: string }
  | { command: "deleteLabel"; labelId: string }
  | { command: "resolveConflict"; conflictId: string; resolution: "local" | "remote" }
  | {
      command: "openCode";
      filePath: string;
      todoId?: string;
      lineStart?: number;
      lineEnd?: number;
    }
  | { command: "deleteTodoLine"; taskId: string }
  | { command: "relinkTodo"; taskId: string }
  | { command: "convertBrokenTask"; taskId: string }
  | { command: "removeCodeRefsForColumn"; colId: string }
  | { command: "assignTask"; taskId: string; identityId?: string }
  | { command: "setTaskDueDate"; taskId: string; dueDate?: number }
  | { command: "setTaskPriority"; taskId: string; priority: Priority }
  | { command: "clearDayTasks"; day: number; dayEnd?: number }
  | { command: "clearDayDueDates"; day: number; dayEnd?: number }
  | { command: "clearPriorityTasks"; priority: Priority }
  | { command: "addIdentity"; displayName: string; sourceId: string; setActive?: boolean }
  | { command: "copyIdentity"; identityId: string; displayName: string; sourceId: string }
  | { command: "addLocalDomain"; name: string }
  | { command: "removeDomain"; name: string }
  | { command: "addRemoteDomain"; provider: string }
  | { command: "editIdentityName"; identityId: string; displayName: string }
  | { command: "removeIdentity"; identityId: string }
  | { command: "setIdentitySkills"; identityId: string; skills: string[] }
  | { command: "setCurrentIdentity"; identityId?: string };

declare const acquireVsCodeApi: () => {
  postMessage: (msg: WebviewOutboundMessage) => void;
};
const vscode = acquireVsCodeApi();

/**
 * This component is meant to be used as a host for an embedded SVG.
 * The outline is a square frame for the other 14x14 icon, that are
 * scaled into the inner area. Nested <svg> element are valid SVG -
 * and Chromium (which renders the webview) supports nested SVG.
 * Usage: <OutlineIcon><EditIcon /></OutlineIcon>
 */
const Decoration = ({ children }: { children?: React.ReactNode }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M2 8V22H22V8" />
    <svg x="6" y="6" width="12" height="12" viewBox="0 0 14 14" overflow="visible">
      {children}
    </svg>
  </svg>
);

const EditIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />
  </svg>
);

// Cross glyph (x), used where an outlined "close/reset" icon is needed.
const CrossIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="32"
    height="32"
    viewBox="0 0 32 32"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <line x1="7" y1="7" x2="25" y2="25" />
    <line x1="25" y1="7" x2="7" y2="25" />
    <rect x="2" y="2" width="28" height="28" rx="1" ry="1" />
  </svg>
);

const DeleteIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polyline points="3 6 5 6 21 6" />
    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    <line x1="10" y1="11" x2="10" y2="17" />
    <line x1="14" y1="11" x2="14" y2="17" />
  </svg>
);

const SaveIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

// Clipboard glyph for the "Copy Task ID" and "Copy Identity" actions.
const ClipboardIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
    <rect x="8" y="2" width="8" height="4" rx="1" ry="1" />
  </svg>
);

// Pickaxe glyph for the "Make it mine" action (figurative : "this is mine, I'm getting to work").
const PickaxeIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M3 9 Q 12 1 21 9" />
    <path d="M12 5.5 V 21" />
  </svg>
);

const PlusIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <line x1="12" y1="5" x2="12" y2="19" />
    <line x1="5" y1="12" x2="19" y2="12" />
  </svg>
);

// The icon for the Domain on the Manage Identities panel
const DomainIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="32"
    height="32"
    viewBox="0 0 32 32"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="2" y="4" width="28" height="26" rx="4" />
    <rect x="6" y="7" width="8" height="8" rx="1" />
    <rect x="6" y="19" width="8" height="8" rx="1" />
    <rect x="18" y="7" width="8" height="8" rx="1" />
    
    <line x1="22" y1="20" x2="22" y2="26" />
    <line x1="19" y1="23" x2="25" y2="23" />
  </svg>
);

// The icon for the Identities list on the Manage Identities panel.
const ProfileHeadIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="32"
    height="32"
    viewBox="0 0 32 32"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx="16" cy="11" r="6" />
    <path d="M5 27a11 11 0 0 1 22 0" />
  </svg>
);

// Arrow out of a box: for action that necessitate to be forwarded somewhere else (like github auth).
const ExternalArrowIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M7 17L17 7" />
    <path d="M8 7h9v9" />
  </svg>
);

// Broom glyph for the "Remove all tasks" (clear column) action.
const BroomIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m 15,10 c 1,-1 6,-10 8,-9 2,1 -5,12 -5,10" />
    <path d="M 2,16 C 8,16 11,9 12.9,9.1 c 2,0.5 5,1 7,4 1,1 -3,8 -5,9.5 C 9.5,23 4,19 2,16 Z" />
    <path d="M 10,12 C 14,15 15,14 19,17" />
    <path d="M 7,20 C 5,20 10,19 10,16" />
    <path d="m 10,22 c 3,-1 5,-4 5,-5" />
  </svg>
);

// Eye glyph for the "switch task view" (collapsed / normal / full) action.
const EyeIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M2 12 C 2 12 6 5 12 5 C 18 5 22 12 22 12 C 22 12 18 19 12 19 C 6 19 2 12 2 12 Z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

// Play (right-pointing triangle) glyph: implies ongoing state within the workflow.
const PlayIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polygon points="7 4 20 12 7 20 7 4" />
  </svg>
);

// Tick glyph : implies complete state within the workflow.
const TickIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

// Last-track glyph: implies starting-point state within the workflow.
const LastTrackIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <line x1="5" y1="5" x2="5" y2="19" />
    <polygon points="19 5 19 19 7 12 19 5" />
  </svg>
);

// Tray glyph: an open-top container; the Tray cell hosts tasks without a due date.
const TrayIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="grey"
    strokeWidth="1"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m 1,14 c 2,-1 5,-1 8,0 0,3 6,3 6,0 2,-1 6,-1 8,0" />
    <path d="m 1,14 c -0.5,4 -0.25,6 0,8 6,0.5 10,1 22,0 0.25,-1 0.5,-4 0,-8" />
    <path d="M 1,14 C 2,10 4,8 7.5,2 c 8,0 8,0 10.5,0 2,4 5,8 5,12" />
  </svg>
);

// "Add column" glyph: a plus inside a square open at the top (like a U).
const AddColumnIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="32"
    height="32"
    viewBox="0 0 32 32"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M2 8V30H30V8" />
    <path d="M16 24V8" />
    <path d="M8 16H24" />
  </svg>
);

const SortIcon = ({ direction }: { direction: "asc" | "desc" }) => {
  const ascending = direction === "asc";
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <line x1="3" y1="6" x2="13" y2="6" />
      <line x1="3" y1="12" x2="10" y2="12" />
      <line x1="3" y1="18" x2="7" y2="18" />
      <line x1="19" y1={ascending ? "6" : "18"} x2="19" y2={ascending ? "18" : "6"} />
      <polyline
        points={ascending ? "16 9 19 6 22 9" : "16 15 19 18 22 15"}
      />
    </svg>
  );
};

// Chain-link glyph marking a task that is promoted / linked to a TODO comment in code.
const LinkIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
    <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
  </svg>
);

// Chain-link with a slash for the Map panel's "Break connection" button.
const BreakLinkIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
    <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    <line x1="4" y1="4" x2="20" y2="20" />
  </svg>
);

const CalendarIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
    <line x1="16" y1="2" x2="16" y2="6" />
    <line x1="8" y1="2" x2="8" y2="6" />
    <line x1="3" y1="10" x2="21" y2="10" />
  </svg>
);

// Table panel sortable column headers.
type TableSortKey = "task" | "status" | "priority" | "due" | "assignee" | "checklist" | "relations" | "updated";

type MapNodePosition = { x: number; y: number };
type MapDragState = {
  taskId: string;
  offsetX: number;
  offsetY: number;
  moved: boolean;
};
type MapPanState = {
  pointerId: number;
  startX: number;
  startY: number;
  startOffsetX: number;
  startOffsetY: number;
  moved: boolean;
};

// Map Panel Zoom configurations:
const minMapZoom = 0.55;
const maxMapZoom = 1.85;
const mapZoomStep = 0.15;

const clampMapZoom = (value: number): number =>
  Math.max(minMapZoom, Math.min(maxMapZoom, Math.round(value * 100) / 100));

type CodeLinkState = "synced" | "diverged" | "broken";

type WebviewInboundMessage =
  | { command: "loadData"; data: LynvoBoard | null; remotePending?: boolean; codeLinkStates?: Record<string, CodeLinkState>; activeIdentityId?: string; completionColumns?: string[]; progressionColumns?: string[]; visiblePanels?: string[]; inCodeEditingEnabled?: boolean; dateFormat?: string; taskView?: LynvoTaskView; bundle?: l10nJsonFormat; lang?: string }
  | { command: "setCodeLinkStates"; states: Record<string, CodeLinkState> }
  | { command: "setRemotePending"; pending: boolean }
  | { command: "switchView"; view: LynvoView }
  | { command: "createTaskResult"; success: boolean; error?: string }
  | { command: "setLanguage"; bundle: l10nJsonFormat; lang?: string }
  | { command: "identityResult"; success: boolean; error?: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isLynvoTaskView = (value: unknown): value is LynvoTaskView =>
  value === "collapsed" || value === "normal" || value === "full";

const isLynvoView = (value: unknown): value is LynvoView =>
  typeof value === "string" && (LYNVO_PANELS_ID as string[]).includes(value);

/** Whether a panel is listed in the `visiblePanels` setting :
 * matched (case-insensitive) on the panel id or its name (English);
 * an empty list keeps all panels visible.
 */
const isPanelVisible = (id: LynvoView, visiblePanels: string[]): boolean => {
  if (visiblePanels.length === 0) {return true;}
  const panel = LYNVO_PANELS.find((entry) => entry.id === id);
  const normalize = (entry: string) => entry.trim().toLowerCase();
  return visiblePanels.some(
    (entry) => normalize(entry) === id
    || (panel !== undefined && normalize(entry) === panel.name.toLowerCase()),
  );
};

/** Cuts a string off after the `max`th character, adding an ellipsis to imply it is longer. */
const truncateText = (value: string, max: number): string =>
  value.length > max ? `${value.slice(0, max)}…` : value;

const parseInboundMessage = (value: unknown): WebviewInboundMessage | null => {
  if (!isRecord(value)) {return null;}
  if (value.command === "loadData") {
    return {
      command: "loadData",
      data: (value.data as LynvoBoard | null) || null,
      remotePending: value.remotePending === true,
      codeLinkStates: (value.codeLinkStates as Record<string, CodeLinkState> | undefined) || {},
      // Preserve the active-identity pointer so that a loadData round-trip (e.g. after setCurrentIdentity)
      // confirms the radio value instead of reverting it to "unset".
      activeIdentityId: typeof value.activeIdentityId === "string" ? value.activeIdentityId : undefined,
      completionColumns: Array.isArray(value.completionColumns)
        ? (value.completionColumns as unknown[]).filter((entry): entry is string => typeof entry === "string")
        : undefined,
      progressionColumns: Array.isArray(value.progressionColumns)
        ? (value.progressionColumns as unknown[]).filter((entry): entry is string => typeof entry === "string")
        : undefined,
      visiblePanels: Array.isArray(value.visiblePanels)
        ? (value.visiblePanels as unknown[]).filter((entry): entry is string => typeof entry === "string")
        : undefined,
      inCodeEditingEnabled: typeof value.inCodeEditingEnabled === "boolean" ? value.inCodeEditingEnabled : undefined,
      dateFormat: typeof value.dateFormat === "string" ? value.dateFormat : undefined,
      taskView: isLynvoTaskView(value.taskView) ? value.taskView : undefined,
      bundle: isRecord(value.bundle) ? (value.bundle as l10nJsonFormat) : undefined,
      lang: typeof value.lang === "string" ? value.lang : undefined,
    };
  }
  if (value.command === "setCodeLinkStates") {
    return { command: "setCodeLinkStates", states: (value.states as Record<string, CodeLinkState>) || {} };
  }
  if (value.command === "setRemotePending") {
    return { command: "setRemotePending", pending: value.pending === true };
  }
  if (value.command === "switchView" && isLynvoView(value.view)) {
    return { command: "switchView", view: value.view };
  }
  if (value.command === "createTaskResult") {
    return {
      command: "createTaskResult",
      success: value.success === true,
      error: typeof value.error === "string" && value.error.length > 0 ? value.error : undefined,
    };
  }
  if (value.command === "setLanguage" && isRecord(value.bundle)) {
    return {
      command: "setLanguage",
      bundle: value.bundle as l10nJsonFormat,
      lang: typeof value.lang === "string" ? value.lang : undefined,
    };
  }
  if (value.command === "identityResult") {
    return {
      command: "identityResult",
      success: value.success === true,
      error: typeof value.error === "string" && value.error.length > 0 ? value.error : undefined,
    };
  }
  return null;
};

const priorityColors: Record<Priority, string> = {
  urgent: "#b71c1c",
  important: "#f8a649",
  normal: "#42d222",
  optional: "#3fb9af",
};


/** Formats a timestamp as a date-only string, honoring the lynvo.dateFormat setting. */
const formatDateString = (timestamp: number, dateFormat: string = "auto"): string => {
  const date = new Date(timestamp);
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  switch (dateFormat) {
    case "yyyy/mm/dd": return `${yyyy}/${mm}/${dd}`;
    case "dd/mm/yyyy": return `${dd}/${mm}/${yyyy}`;
    case "mm/dd/yyyy": return `${mm}/${dd}/${yyyy}`;
    default: return date.toLocaleDateString();
  }
};

const formatDateTime = (timestamp: number, dateFormat: string = "auto") => {
  const date = new Date(timestamp);
  return `${formatDateString(timestamp, dateFormat)} ${date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  })}`;
};

const toDateInputValue = (timestamp?: number) => {
  if (!timestamp) {return "";}
  const dt = new Date(timestamp);
  const year = dt.getFullYear();
  const month = `${dt.getMonth() + 1}`.padStart(2, "0");
  const day = `${dt.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const fromDateInputValue = (value: string): number | undefined => {
  if (!value) {return undefined;}
  const ts = new Date(`${value}T23:59:59`).getTime();
  return Number.isFinite(ts) ? ts : undefined;
};

/** Local midnight of a timestamp (groups tasks by day on the Calendar panel). */
const startOfDayLocal = (ts: number): number => {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** Whether two timestamps fall on the same local day. */
const isSameLocalDay = (a?: number, b?: number): boolean =>
  Boolean(a && b && startOfDayLocal(a) === startOfDayLocal(b));

/** Sentinel "column" IDs used while the Create Task form is open from a panel's
 * task list (the form is then not attached to a board column). One per panel so
 * that each can be targeted independently (different target column, prefill,...).
 * Never sent to the host: submitNewTask resolves them to a real column first. */
const CALENDAR_CREATE_SENTINEL = "lynvo-calendar";
const EISENHOWER_CREATE_SENTINEL = "lynvo-eisenhower";
const MAP_CREATE_SENTINEL = "lynvo-map";

// The index of the Tray Cell (storing "tasks with no due date") is Cell #0.
// Any real day is a non-zero local-midnight timestamp.
const TRAY_CELL_DAY = 0;

// Label-filter sentinel values :
// "My Skills" = tasks labelled with the active identity's skills;
// "None" = tasks carrying no label (free to be taken by anyone).
// The "lynvo:" prefix can't collide with a real label id.
const MY_SKILLS_FILTER = "lynvo:my-skills";
const NO_LABELS_FILTER = "lynvo:none";

const getReadableTextColor = (hexColor: string): string => {
  const match = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hexColor);
  if (!match) {return "var(--vscode-foreground)";}

  const red = parseInt(match[1], 16);
  const green = parseInt(match[2], 16);
  const blue = parseInt(match[3], 16);
  const luminance = (0.299 * red + 0.587 * green + 0.114 * blue) / 255;
  return luminance > 0.58 ? "#0d1117" : "#ffffff";
};

/** Shared count badge (circle) used by the Calendar day cells and the Eisenhower quadrant cells. */
const countBadge = (count: number) => (
  <span
    style={{
      minWidth: "18px",
      height: "18px",
      borderRadius: "50%",
      backgroundColor: "var(--vscode-button-background)",
      color: "var(--vscode-button-foreground, #fff)",
      fontSize: "11px",
      lineHeight: "18px",
      textAlign: "center",
      padding: "0 3px",
    }}
  >
    {count > 99 ? "99+" : count}
  </span>
);

/** Border of a selectable grid cell (day cell / priority cell), highlighted when selected. */
const cellBorder = (selected: boolean) =>
  selected
    ? "2px solid var(--vscode-focusBorder)"
    : "1px solid var(--lynvo-border, var(--vscode-panel-border, #3a3a3a))";

const getDueState = (task: LynvoTask): "none" | "future" | "soon" | "overdue" => {
  if (!task.dueDate) {return "none";}
  const now = Date.now();
  if (task.dueDate < now) {return "overdue";}
  return task.dueDate - now < 1000 * 60 * 60 * 24 * 3 ? "soon" : "future";
};

// Detect macOS so UI hints can show the correct modifier key (Cmd vs Ctrl).
const isMacOS = (): boolean =>
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad|iPod/.test((navigator as { platform?: string }).platform || navigator.userAgent);

// The modifier key word for the current UI: Cmd on macOS,
// Strg in the German UI, Ctrl everywhere else.
const getModifierKeyLabel = (): string =>
  isMacOS() ? "Cmd" : getWebviewLanguage() === "de" ? "Strg" : "Ctrl";

/**
 * A tidy, overlap-free layout for the Map nodes:
 * one vertical "swim lane" per Board column (tasks stacked in board order,
 * each lane's stack centered vertically), lanes spread evenly across the canvas.
 * Used both as the default placement of untouched nodes and by the "Tidy up" action.
 */
const tidyMapLayout = (
  tasks: LynvoTask[],
  columns: LynvoColumn[],
): { positions: Record<string, MapNodePosition>; width: number; height: number } => {
  const laneSpacing = 320;
  const rowSpacing = 96;
  const margin = 140;

  // One lane per column; tasks whose column no longer exists land in the first lane.
  const lanes: LynvoTask[][] = columns.map((column) =>
    tasks.filter((task) => task.status === column.id),
  );
  for (const task of tasks) {
    if (!columns.some((column) => column.id === task.status)) {
      lanes[0].push(task);
    }
  }

  const laneCount = Math.max(lanes.length, 1);
  const width = Math.max(1180, margin * 2 + (laneCount - 1) * laneSpacing + 240);
  const maxRows = Math.max(1, ...lanes.map((lane) => lane.length));
  const height = Math.max(720, margin * 2 + (maxRows - 1) * rowSpacing + 160);

  const usableWidth = width - margin * 2;
  const positions: Record<string, MapNodePosition> = {};
  lanes.forEach((lane, laneIndex) => {
    const x = laneCount === 1 ? width / 2 : margin + usableWidth * (laneIndex / (laneCount - 1));
    const yStart = height / 2 - ((lane.length - 1) / 2) * rowSpacing;
    lane.forEach((task, rowIndex) => {
      positions[task.id] = {
        x: Math.max(90, Math.min(width - 90, x)),
        y: Math.max(70, Math.min(height - 70, yStart + rowIndex * rowSpacing)),
      };
    });
  });

  return { positions, width, height };
};

const sanitizeMarkdownHref = (href: string): string | null => {
  try {
    const parsed = new URL(href);
    return ["http:", "https:", "mailto:"].includes(parsed.protocol) ? href : null;
  } catch {
    return href.startsWith("#") ? href : null;
  }
};

const renderInlineText = (text: string) => {
  const parts = text.split(/(`[^`]+`|\[[^\]]+\]\([^)]+\))/g);
  return parts.map((part, index) => {
    if (part.startsWith("`") && part.endsWith("`")) {
      return (
        <code key={index} style={{ background: "var(--vscode-textCodeBlock-background)", padding: "1px 4px", borderRadius: "3px" }}>
          {part.slice(1, -1)}
        </code>
      );
    }

    const linkMatch = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (linkMatch) {
      const safeHref = sanitizeMarkdownHref(linkMatch[2]);
      if (!safeHref) {
        return <React.Fragment key={index}>{linkMatch[1]}</React.Fragment>;
      }

      return (
        <a
          key={index}
          href={safeHref}
          rel="noreferrer"
          style={{ color: "var(--vscode-textLink-foreground)" }}
        >
          {linkMatch[1]}
        </a>
      );
    }

    return <React.Fragment key={index}>{part}</React.Fragment>;
  });
};

const renderRichText = (text: string) => {
  const lines = text.split("\n");
  const blocks: React.ReactNode[] = [];
  let codeLines: string[] = [];
  let inCode = false;

  lines.forEach((line, index) => {
    if (line.trim().startsWith("```")) {
      if (inCode) {
        blocks.push(
          <pre key={`code-${index}`} style={{ overflowX: "auto", background: "var(--vscode-textCodeBlock-background)", padding: "8px", borderRadius: "4px", fontSize: "11px" }}>
            <code>{codeLines.join("\n")}</code>
          </pre>,
        );
        codeLines = [];
      }
      inCode = !inCode;
      return;
    }

    if (inCode) {
      codeLines.push(line);
      return;
    }

    const checklistMatch = line.match(/^\s*-\s+\[( |x)\]\s+(.+)$/i);
    if (checklistMatch) {
      blocks.push(
        <div key={index} style={{ display: "flex", gap: "6px", alignItems: "center" }}>
          <input type="checkbox" checked={checklistMatch[1].toLowerCase() === "x"} readOnly />
          <span>{renderInlineText(checklistMatch[2])}</span>
        </div>,
      );
      return;
    }

    const listMatch = line.match(/^\s*-\s+(.+)$/);
    if (listMatch) {
      blocks.push(
        <div key={index} style={{ paddingLeft: "10px" }}>
          • {renderInlineText(listMatch[1])}
        </div>,
      );
      return;
    }

    if (line.startsWith(">")) {
      blocks.push(
        <blockquote key={index} style={{ margin: "4px 0", paddingLeft: "8px", borderLeft: "2px solid var(--vscode-widget-border)", color: "var(--vscode-descriptionForeground)" }}>
          {renderInlineText(line.replace(/^>\s?/, ""))}
        </blockquote>,
      );
      return;
    }

    blocks.push(
      <div key={index}>
        {line.trim() ? renderInlineText(line) : <br />}
      </div>,
    );
  });

  if (codeLines.length > 0) {
    blocks.push(
      <pre key="code-tail" style={{ overflowX: "auto", background: "var(--vscode-textCodeBlock-background)", padding: "8px", borderRadius: "4px", fontSize: "11px" }}>
        <code>{codeLines.join("\n")}</code>
      </pre>,
    );
  }

  return blocks;
};

const formatConflictValue = (value: string | number | null): string =>
  value === null || value === undefined || value === "" ? "Empty" : String(value);

const renderConflictDiff = (
  localValue: string | number | null,
  remoteValue: string | number | null,
) => {
  const localText = formatConflictValue(localValue);
  const remoteText = formatConflictValue(remoteValue);
  const localLines = localText.split("\n");
  const remoteLines = remoteText.split("\n");
  const lineCount = Math.max(localLines.length, remoteLines.length);

  if (lineCount <= 1 && localText.length < 90 && remoteText.length < 90) {
    return null;
  }

  return (
    <div style={{ border: "1px solid var(--vscode-widget-border)", borderRadius: "6px", overflow: "hidden", marginBottom: "10px" }}>
      {Array.from({ length: lineCount }).map((_, index) => {
        const localLine = localLines[index] ?? "";
        const remoteLine = remoteLines[index] ?? "";
        const changed = localLine !== remoteLine;
        if (!changed) {
          return (
            <div key={index} style={{ display: "grid", gridTemplateColumns: "1fr 1fr", fontSize: "11px", color: "var(--vscode-descriptionForeground)" }}>
              <div style={{ padding: "4px 8px", borderRight: "1px solid var(--vscode-widget-border)" }}>{localLine || " "}</div>
              <div style={{ padding: "4px 8px" }}>{remoteLine || " "}</div>
            </div>
          );
        }

        return (
          <div key={index} style={{ display: "grid", gridTemplateColumns: "1fr 1fr", fontSize: "11px" }}>
            <div style={{ padding: "4px 8px", borderRight: "1px solid var(--vscode-widget-border)", backgroundColor: "rgba(248, 81, 73, 0.14)" }}>
              {localLine || " "}
            </div>
            <div style={{ padding: "4px 8px", backgroundColor: "rgba(63, 185, 80, 0.14)" }}>
              {remoteLine || " "}
            </div>
          </div>
        );
      })}
    </div>
  );
};

const lynvoStyles = `
  :root {
    color-scheme: light dark;
    --lynvo-border: var(--vscode-widget-border, #3d444d);
    --lynvo-panel: var(--vscode-sideBar-background, #161b22);
    --lynvo-panel-background: #f195e003;
    --lynvo-panel-strong: var(--vscode-editorWidget-background, #1f242c00);
    --lynvo-card-bg: var(--vscode-editor-background, #0d1117);
    --lynvo-hover: var(--vscode-list-hoverBackground, #1f2937);
    --lynvo-code-link: var(--vscode-editorComment-foreground, #3fb950);
    --lynvo-code-link-broken: var(--vscode-editorError-foreground, #f85149);
    --lynvo-code-link-diverged: var(--vscode-editorWarning-foreground, #d29922);
    /* Code link present but "Enable In-Code Editing" is off: link-only, no propagation. */
    --lynvo-code-link-detached: var(--vscode-charts-blue, #58a6ff);
    --lynvo-radius: 8px;
    --lynvo-calendar-day: #5996b27a;
  }

  * { box-sizing: border-box; }

  body {
    margin: 0;
    color: var(--vscode-foreground, #e6edf3);
    background: var(--vscode-editor-background, #0d1117);
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
  }

  button, input, select, textarea {
    font: inherit;
  }

  button {
    min-height: 28px;
    border-radius: 6px;
    border: 1px solid var(--lynvo-border);
    background: var(--vscode-button-secondaryBackground, #30363d);
    color: var(--vscode-button-secondaryForeground, #f0f6fc);
    cursor: pointer;
  }

  button:hover:not(:disabled) {
    background: var(--vscode-button-secondaryHoverBackground, #3d444d);
  }

  button:disabled {
    cursor: not-allowed;
    opacity: 0.7;
  }

  input, select, textarea {
    border-radius: 6px;
    border: 1px solid var(--vscode-input-border, var(--lynvo-border));
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    outline: none;
  }

  input:focus, select:focus, textarea:focus, button:focus-visible {
    outline: 1px solid var(--vscode-focusBorder);
    outline-offset: 1px;
  }

  .lynvo-shell {
    height: 100vh;
    display: grid;
    grid-template-rows: auto auto 1fr;
    /* Constrain the single column to the shell's width: an unconstrained auto
       track would grow to the content's width, so inner overflow-auto
       panels (e.g. the identities table) would never got a chance to scroll. */
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
    padding: 16px;
    overflow: hidden;
  }

  .lynvo-metrics {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
    gap: 8px;
  }

  .lynvo-stat {
    background: var(--lynvo-panel-strong);
    border: 1px solid var(--lynvo-border);
    border-radius: var(--lynvo-radius);
    padding: 10px 12px;
  }

  .lynvo-stat-label {
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    margin-bottom: 4px;
  }

  .lynvo-stat-value {
    font-size: 21px;
    font-weight: 700;
    letter-spacing: 0;
  }

  .lynvo-toolbar {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
    border-bottom: 1px solid var(--lynvo-border);
    padding-bottom: 10px;
  }

  .lynvo-nav {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    min-width: 0;
  }

  .lynvo-brand {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-right: 6px;
    font-size: 20px;
    font-weight: 800;
    letter-spacing: 0;
    color: var(--vscode-foreground);
  }

  .lynvo-brand-mark {
    width: 20px;
    height: 20px;
    border-radius: 6px;
    background: transparent;
    color: var(--vscode-foreground, #f0f6fc);
    display: inline-grid;
    place-items: center;
    font-size: 12px;
    font-weight: 800;
  }

  .lynvo-brand-mark::before {
    content: "";
    width: 3px;
    height: 12px;
    border-radius: 2px;
    background: #58a6ff;
    box-shadow: 6px -3px 0 #3fb950, 12px 2px 0 #d29922;
  }

  .lynvo-tab {
    padding: 5px 10px;
    background: transparent;
    color: var(--vscode-descriptionForeground);
  }

  .lynvo-tab.active {
    background: var(--vscode-button-background);
    border-color: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
  }

  .lynvo-actions {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
    padding: 10px;
  }

  .lynvo-filters {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .lynvo-search {
    width: 220px;
    padding: 6px 8px;
  }

  .lynvo-board {
    display: flex;
    gap: 12px;
    min-height: 0;
    overflow-x: auto;
    align-items: stretch;
    padding-bottom: 10px;
  }

  .lynvo-column {
    flex: 0 0 320px;
    min-height: 0;
    height: 100%;
    overflow-y: auto;
    background: var(--lynvo-panel);
    border: 1px solid var(--lynvo-border);
    border-radius: var(--lynvo-radius);
    padding: 12px;
    scrollbar-color: var(--vscode-scrollbarSlider-background, #30363d) transparent;
  }

  .lynvo-column-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    margin-bottom: 12px;
    position: sticky;
    top: -12px;
    z-index: 5;
    padding: 12px 0 10px;
    background: var(--lynvo-panel);
    border-bottom: 1px solid var(--lynvo-border);
    box-shadow: 0 8px 12px -10px rgba(0, 0, 0, 0.75);
  }

  .lynvo-column-title {
    min-width: 0;
    margin: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    font-weight: 700;
    letter-spacing: 0;
  }

  .lynvo-count {
    color: var(--vscode-descriptionForeground);
    font-size: 11px;
    font-weight: 600;
  }

  .lynvo-card {
    background: var(--lynvo-card-bg);
    border: 1px solid var(--lynvo-border);
    padding: 12px;
    margin-bottom: 10px;
    border-radius: var(--lynvo-radius);
    position: relative;
    box-shadow: 0 1px 2px rgba(0,0,0,0.18);
    transition: border-color 120ms ease, transform 120ms ease, background 120ms ease;
  }

  .lynvo-card:hover {
    border-color: var(--vscode-focusBorder);
    transform: translateY(-1px);
  }

  .icon-btn {
    width: 26px;
    min-width: 26px;
    min-height: 26px;
    padding: 0;
    display: inline-grid;
    place-items: center;
    font-size: 11px;
    font-weight: 700;
    cursor: pointer;
  }

  .icon-btn.delete:hover {
    border-color: #f85149;
    color: #f85149;
  }

  .lynvo-relation-anchor:hover {
    text-decoration: underline;
  }

  .lynvo-map-controls {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px;
    border: 1px solid var(--lynvo-border);
    border-radius: var(--lynvo-radius);
    background: var(--lynvo-panel);
  }

  .lynvo-map-controls button {
    min-width: 30px;
    min-height: 26px;
    padding: 0 8px;
  }

  .lynvo-map-zoom-value {
    min-width: 48px;
    text-align: center;
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
  }

  .lynvo-task-map {
    position: relative;
    min-height: 520px;
    overflow: hidden;
    cursor: grab;
    user-select: none;
    border: 1px solid var(--lynvo-border);
    border-radius: var(--lynvo-radius);
    background:
      radial-gradient(circle at center, rgba(88, 166, 255, 0.12), transparent 34%),
      radial-gradient(circle at 70% 28%, rgba(63, 185, 80, 0.08), transparent 24%),
      radial-gradient(circle at 28% 72%, rgba(210, 153, 34, 0.08), transparent 22%),
      var(--lynvo-panel);
  }

  .lynvo-task-map.panning {
    cursor: grabbing;
  }

  .lynvo-task-map:focus {
    outline: 1px solid var(--vscode-focusBorder);
    outline-offset: -1px;
  }

  .lynvo-task-map-zoom-surface {
    position: absolute;
    inset: 0;
    min-width: 100%;
    min-height: 100%;
  }

  /* While a zoom change animates, the pan (translate) shares EXACTLY the canvas's
     scale transition (same 120ms ease curve): the anchored center point then stays
     fixed during the transition, so that the zoom glides instead of shaking.
     The class is temporary (removed 130ms later or as soon as a pan starts),
     so dragging the background always tracks the pointer 1:1. */
  .lynvo-task-map-zoom-surface.zoom-anim {
    transition: transform 120ms ease;
  }

  .lynvo-task-map-canvas {
    position: relative;
    min-width: 100%;
    min-height: 100%;
    transform-origin: 0 0;
    transition: transform 120ms ease;
  }

  .lynvo-task-map-canvas svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
  }

  .lynvo-map-node {
    position: absolute;
    max-width: 220px;
    padding: 7px 14px 7px 11px;
    border-radius: 999px;
    transform: translate(-50%, -50%);
    display: inline-flex;
    align-items: center;
    gap: 8px;
    text-align: left;
    background: var(--vscode-editor-background);
    color: var(--vscode-foreground);
    cursor: grab;
    box-shadow: 0 6px 16px rgba(0, 0, 0, 0.22);
    transition: transform 140ms ease, box-shadow 140ms ease, opacity 140ms ease;
    touch-action: none;
  }

  .lynvo-map-node-dot {
    flex-shrink: 0;
    width: 11px;
    height: 11px;
    border-radius: 50%;
  }

  .lynvo-map-node-body {
    display: flex;
    flex-direction: column;
    min-width: 0;
    max-width: 180px;
  }

  .lynvo-map-node-title {
    font-size: 12px;
    font-weight: 650;
    line-height: 1.2;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .lynvo-map-node-status {
    font-size: 10px;
    font-weight: 500;
    line-height: 1.2;
    color: var(--vscode-descriptionForeground);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .lynvo-map-node:hover,
  .lynvo-map-node.selected {
    transform: translate(-50%, -50%) scale(1.05);
    box-shadow: inset 0 1px 0 rgba(255,255,255,0.22), 0 20px 42px rgba(0, 0, 0, 0.38);
  }

  .lynvo-map-node:active {
    cursor: grabbing;
  }

  .lynvo-map-node.overdue {
    opacity: 0.68;
    box-shadow: 0 0 0 4px rgba(248, 81, 73, 0.22), 0 10px 24px rgba(0, 0, 0, 0.28);
  }

  .lynvo-map-node.soon {
    opacity: 0.86;
    box-shadow: 0 0 0 4px rgba(210, 153, 34, 0.22), 0 10px 24px rgba(0, 0, 0, 0.28);
  }

  .lynvo-map-empty {
    height: 100%;
    min-height: 320px;
    display: grid;
    place-items: center;
    color: var(--vscode-descriptionForeground);
  }

  .lynvo-relation-row {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 8px;
    align-items: center;
    padding: 8px 0;
    border-top: 1px solid var(--lynvo-border);
  }

  .lynvo-relation-meta {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    font-size: 11px;
  }

  @media (max-width: 820px) {
    .lynvo-shell {
      padding: 10px;
    }

    .lynvo-toolbar {
      grid-template-columns: 1fr;
    }

    .lynvo-actions {
      justify-content: space-between;
    }

    .lynvo-search {
      width: min(100%, 260px);
    }
  }
`;

const iconButtonStyle: React.CSSProperties = {
  padding: "2px 5px",
  lineHeight: 0,
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
};

const panelsUniformBackgroundShape: React.CSSProperties = {
  backgroundColor: "var(--lynvo-panel-background)",
  borderRadius: "8px",
};

// Reusable task-filter controls, shared by every panel that lists tasks
// (Board, Table, Calendar, Eisenhower, Map).
// Defined at module scope (not inside App) so that React keeps a stable
// component identity across re-renders: defining them per render would
// remount the search <input> on every keystroke and drop focus.
const FilterSearch = ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
  <div style={{ position: "relative" }}>
    <input
      className="lynvo-search"
      placeholder={t("Search tasks...")}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      style={{ paddingRight: value.length > 0 ? "26px" : undefined }}
      aria-label={t("Search tasks")}
    />
    {value.length > 0 && (
      <button
        type="button"
        onClick={() => onChange("")}
        title={t("Clear search")}
        aria-label={t("Clear search")}
        style={{
          position: "absolute",
          right: "4px",
          top: "50%",
          transform: "translateY(-50%)",
          border: "none",
          background: "transparent",
          padding: "2px 4px",
          margin: 0,
          cursor: "pointer",
          color: "var(--vscode-descriptionForeground)",
          fontSize: "14px",
          lineHeight: 1,
          display: "inline-flex",
          alignItems: "center",
        }}
      >
        <span aria-hidden="true">×</span>
      </button>
    )}
  </div>
);

const FilterLabels = ({ value, onChange, labels }: { value: string; onChange: (value: string) => void; labels: LynvoLabel[] }) => (
  <select value={value} onChange={(e) => onChange(e.target.value)} style={{ padding: "6px" }}>
    <option value="">{t("All labels")}</option>
    {labels.map((label) => (
      <option key={label.id} value={label.id}>{label.name}</option>
    ))}
    <option value={MY_SKILLS_FILTER}>{t("My Skills")}</option>
    <option value={NO_LABELS_FILTER}>{t("None")}</option>
  </select>
);

const FilterPriorities = ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
  <select value={value} onChange={(e) => onChange(e.target.value)} style={{ padding: "6px" }}>
    <option value="">{t("All priorities")}</option>
    {PRIORITY_NAMES_ORDERED.map((p) => (
      <option key={p} value={p}>{t(p)}</option>
    ))}
  </select>
);

const FilterStatuses = ({ value, onChange, columns }: { value: string; onChange: (value: string) => void; columns: LynvoColumn[] }) => (
  <select value={value} onChange={(e) => onChange(e.target.value)} style={{ padding: "6px" }}>
    <option value="">{t("All statuses")}</option>
    {columns.map((col) => (
      <option key={col.id} value={col.id}>{col.title}</option>
    ))}
  </select>
);

const FilterReset = ({ onReset, disabled }: { onReset: () => void; disabled: boolean }) => (
  <button type="button" className="icon-btn" style={iconButtonStyle} onClick={onReset} disabled={disabled} title={t("Reset filters")} aria-label={t("Reset filters")}><CrossIcon /></button>
);

export const App: React.FC = () => {
  const [boardData, setBoardData] = useState<LynvoBoard | null>(null);
  // A runtime language-switch to re-renders the whole view
  // with the new bundle (including the relationLabels memo below).
  const [langVersion, setLangVersion] = useState(0);
  const relationLabels = useMemo<Record<LynvoTaskRelationType, string>>(
    () => ({
      blocks: t("Blocks"),
      "blocked-by": t("Blocked by"),
      related: t("Related"),
      duplicates: t("Duplicates"),
    }),
    [langVersion],
  );
  const [activeView, setActiveView] = useState<LynvoView>(LYNVO_PANELS_VISIBLE_FALLBACK);
  // Identity management (Manage Identities panel).
  const [activeIdentityId, setActiveIdentityId] = useState<string | undefined>(undefined);
  // Column-name fragments (lynvo.columnsOfCompletions setting) that offer the
  // "remove linked TODO comments" nudge, and are excluded from label usage counts.
  const [completionColumns, setCompletionColumns] = useState<string[]>([]);
  // Column-name fragments (lynvo.columnsOfProgression setting) whose tasks are
  // considered Active / In Progress for the Insights "In progress" metric.
  const [progressionColumns, setProgressionColumns] = useState<string[]>([]);
  // Date format (lynvo.dateFormat setting) for due dates and timestamps;
  // "auto" follows the system locale.
  const [dateFormat, setDateFormat] = useState<string>("auto");
  // Panel names (lynvo.visiblePanels setting) accessible from the top bar.
  // An empty list keeps all panels visible so that the board is never without any view.
  const [visiblePanels, setVisiblePanels] = useState<string[]>([]);
  // The panel actually rendered: the requested activeView when it is still
  // accessible from the top bar, otherwise the first visible one.
  const visiblePanelIds = LYNVO_PANELS.filter((panel) => isPanelVisible(panel.id, visiblePanels)).map((panel) => panel.id);
  const currentView: LynvoView = visiblePanelIds.includes(activeView)
    ? activeView
    : (visiblePanelIds[0] ?? activeView);
  // Whether board -> code propagation is on (lynvo.enableInCodeEditing setting).
  // When off, a code-linked task keeps its own data on both sides (link-only).
  const [inCodeEditingEnabled, setInCodeEditingEnabled] = useState(true);
  // How task cards are rendered (collapsed | normal | full). A per-user display
  // preference persisted by the host into workspaceState and echoed back on load.
  const [taskView, setTaskView] = useState<LynvoTaskView>("normal");
  const [newIdentityName, setNewIdentityName] = useState("");
  const [newIdentityDomain, setNewIdentityDomain] = useState("local");
  // Whether the newly-created identity should become the active one right away.
  const [newIdentitySetActive, setNewIdentitySetActive] = useState(false);
  const [identityError, setIdentityError] = useState("");
  const [editingIdentityId, setEditingIdentityId] = useState<string | null>(null);
  const [editIdentityName, setEditIdentityName] = useState("");
  // Skills editor popup: which identity's skills are being edited, and the draft set.
  const [skillsEditorIdentityId, setSkillsEditorIdentityId] = useState<string | null>(null);
  const [draftSkills, setDraftSkills] = useState<string[]>([]);
  const [identitySearch, setIdentitySearch] = useState("");
  const [identitySortKey, setIdentitySortKey] = useState<"name" | "added" | "recent" | "domain">("name");
  const [identitySortAsc, setIdentitySortAsc] = useState(true);
  // Skill filters: `#skill:` tokens that resolved to a known skill while
  // typing become persistent bubbles (they survive clearing the search input).
  const [skillFilterIds, setSkillFilterIds] = useState<string[]>([]);
  // How several skill filters combine: "and" (identity must carry all of them),
  // "or" (any of them), or "not" (none of them). Default: AND.
  const [skillFilterMode, setSkillFilterMode] = useState<"and" | "or" | "not">("and");
  // The Insights "Workforce spread" column focus. Empty string ("") means every column.
  // Lets the manager narrow the task-side metrics to a column
  // (e.g. exclude the Archive column from the spread).
  const [workforceColumnFilter, setWorkforceColumnFilter] = useState("");
  // Session-only tracking of set active identities (most recent first).
  // Intentionally in-memory: it is lost when the extension / webview restarts.
  // Meant as a convenience when switching the active identity.
  const [recentIdentityIds, setRecentIdentityIds] = useState<string[]>([]);
  // "Add domain" form: a domain groups identities. "local" always exists;
  // third-party domains are created by signing in with a provider (GitHub for now).
  const [showAddDomain, setShowAddDomain] = useState(false);
  const [domainInputType, setDomainInputType] = useState<"text" | "thirdparty">("text");
  const [domainName, setDomainName] = useState("");
  const [domainProvider, setDomainProvider] = useState("github");
  const [selectedMapTaskId, setSelectedMapTaskId] = useState<string | null>(null);
  // The Map panel's pending connection operation: the relation type a Ctrl/Cmd+click creates.
  const [mapRelationMode, setMapRelationMode] = useState<LynvoTaskRelationType>("related");
  const [mapNodePositions, setMapNodePositions] = useState<Record<string, MapNodePosition>>({});
  const [mapZoom, setMapZoom] = useState(1);
  const [isMapPanning, setIsMapPanning] = useState(false);
  const [mapPanOffset, setMapPanOffset] = useState({ x: 0, y: 0 });
  // True while a zoom change is animating: the pan (surface) then shares the canvas's
  // transform transition so that the anchored center point does not drift mid-transition.
  const [zoomAnimating, setZoomAnimating] = useState(false);
  const zoomAnimTimerRef = useRef<number | null>(null);

  const stopZoomAnimation = () => {
    if (zoomAnimTimerRef.current !== null) {
      window.clearTimeout(zoomAnimTimerRef.current);
      zoomAnimTimerRef.current = null;
    }
    setZoomAnimating(false);
  };

  const startZoomAnimation = () => {
    stopZoomAnimation();
    setZoomAnimating(true);
    // Slightly longer than the 120ms transform transition the class enables.
    zoomAnimTimerRef.current = window.setTimeout(() => {
      zoomAnimTimerRef.current = null;
      setZoomAnimating(false);
    }, 130);
  };

  const [searchTerm, setSearchTerm] = useState("");
  const [activeFilterLabel, setActiveFilterLabel] = useState<string>("");
  const [activePriorityFilter, setActivePriorityFilter] = useState<string>("");
  const [activityTypeFilter, setActivityTypeFilter] = useState<string>("");
  const [activityUserFilter, setActivityUserFilter] = useState<string>("");
  const [isSyncing, setIsSyncing] = useState(false);
  const [remotePending, setRemotePending] = useState(false);
  const [codeLinkStates, setCodeLinkStates] = useState<Record<string, CodeLinkState>>({});

  const [addingTaskColId, setAddingTaskColId] = useState<string | null>(null);
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newTaskDesc, setNewTaskDesc] = useState("");
  const [newTaskLabels, setNewTaskLabels] = useState<string[]>([]);
  const [newTaskPriority, setNewTaskPriority] = useState<Priority>(DEFAULT_PRIORITY);
  const [newTaskDueDate, setNewTaskDueDate] = useState("");
  const [newTaskError, setNewTaskError] = useState("");
  // Quick "Add Task" row (bottom of the Table panel): title + status + priority only.
  const [quickTaskTitle, setQuickTaskTitle] = useState("");
  const [quickTaskStatus, setQuickTaskStatus] = useState("");
  const [quickTaskPriority, setQuickTaskPriority] = useState<Priority>(DEFAULT_PRIORITY);
  const [quickTaskDueDate, setQuickTaskDueDate] = useState("");
  // The last-used assignee is kept after each add (like the due date) for quick repeat adds.
  const [quickTaskAssignee, setQuickTaskAssignee] = useState("");
  // Table panel in-place editing state (one active edit at a time per field).
  const [tableTextEdit, setTableTextEdit] = useState<{ taskId: string; title: string; description: string } | null>(null);
  const [tableDueEditTaskId, setTableDueEditTaskId] = useState<string | null>(null);
  const [tableNewChecklist, setTableNewChecklist] = useState<{ taskId: string; text: string } | null>(null);
  const [tableNewRelation, setTableNewRelation] = useState<{ taskId: string; type: LynvoTaskRelationType; targetTaskId: string } | null>(null);
  // Table panel: the hidden (toggled off) column keys; the Title column is always visible.
  const [tableHiddenColumns, setTableHiddenColumns] = useState<string[]>([]);
  // Table panel: the sortable column header currently active and its direction.
  // Default sort is by Task (title), ascending.
  const [tableSortKey, setTableSortKey] = useState<TableSortKey>("task");
  const [tableSortDir, setTableSortDir] = useState<"asc" | "desc">("asc");
  // The row briefly highlighted after a jump from a derived relation link.
  const [tableFlashTaskId, setTableFlashTaskId] = useState<string | null>(null);
  const tableFlashTimeoutRef = useRef<number | null>(null);

  // Calendar panel: the month displayed in the picker (1 = January)
  // and the selected day cell (local midnight timestamp). Both default to today.
  const [calendarMonth, setCalendarMonth] = useState(() => new Date().getMonth() + 1);
  const [calendarYear, setCalendarYear] = useState(() => new Date().getFullYear());
  const [selectedDay, setSelectedDay] = useState<number>(() => startOfDayLocal(Date.now()));
  // End of the day range selection (start-of-day timestamp); 0 = single day.
  const [selectedDayEnd, setSelectedDayEnd] = useState<number>(0);
  // Calendar panel: the panel root (for the horizontal-swipe month change, which
  // must yield to a real horizontal scroll) and the last swipe trigger timestamp.
  const calendarRootRef = useRef<HTMLDivElement | null>(null);
  const calendarSwipeRef = useRef<number>(0);
  // Status (column) filter for the Calendar / Eisenhower task lists; "" = all statuses.
  const [statusFilter, setStatusFilter] = useState<string>("");
  // Eisenhower panel: the selected quadrant (priority) cell.
  const [selectedPriority, setSelectedPriority] = useState<Priority>("urgent");

  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [editLabelIds, setEditLabelIds] = useState<string[]>([]);
  const [editPriority, setEditPriority] = useState<Priority>(DEFAULT_PRIORITY);
  const [editDueDate, setEditDueDate] = useState("");
  const [editAssigneeId, setEditAssigneeId] = useState<string>("");

  const [isAddingColumn, setIsAddingColumn] = useState(false);
  const [newColTitle, setNewColTitle] = useState("");
  const [newColColor, setNewColColor] = useState("#007acc");

  const [editingColId, setEditingColId] = useState<string | null>(null);
  const [editColTitle, setEditColTitle] = useState("");
  const [editColColor, setEditColColor] = useState("");

  const [newLabelName, setNewLabelName] = useState("");
  const [newLabelColor, setNewLabelColor] = useState("#f85149");
  const [editingLabelId, setEditingLabelId] = useState<string | null>(null);
  const [editLabelName, setEditLabelName] = useState("");
  const [editLabelColor, setEditLabelColor] = useState("#f85149");
  const [labelsSortAsc, setLabelsSortAsc] = useState(true);
  const [labelsSortKey, setLabelsSortKey] = useState<"name" | "usage">("name");
  const [labelError, setLabelError] = useState<string | null>(null);
  const [checklistDrafts, setChecklistDrafts] = useState<Record<string, string>>({});
  // The edit form's FULL desired checklist:
  // existing items keep their id, new items have none.
  // Committed atomically on Save, discarded on Cancel.
  const [draftChecklistByTask, setDraftChecklistByTask] = useState<
    Record<string, Array<{ key: string; id?: string; text: string; done: boolean }>>
  >({});
  const [relationTargetByTask, setRelationTargetByTask] = useState<Record<string, string>>({});
  const [relationTypeByTask, setRelationTypeByTask] = useState<
    Record<string, LynvoTaskRelationType>
  >({});
  // The edit form's FULL desired relations:
  // existing keep their id, new have none.
  const [draftRelationsByTask, setDraftRelationsByTask] = useState<
    Record<string, Array<{ key: string; id?: string; targetTaskId: string; relationType: LynvoTaskRelationType }>>
  >({});

  const draggedTaskRef = useRef<string | null>(null);
  const draggedFromColumnRef = useRef<string | null>(null);
  const dragOverTaskRef = useRef<string | null>(null);
  const mapCanvasRef = useRef<HTMLDivElement | null>(null);
  const mapViewportRef = useRef<HTMLDivElement | null>(null);
  const mapDragRef = useRef<MapDragState | null>(null);
  const mapPanRef = useRef<MapPanState | null>(null);
  const suppressMapClickRef = useRef<string | null>(null);
  // The opened "add task" form, the ref is used to make its host column scroll to it when opened.
  const addTaskFormRef = useRef<HTMLDivElement | null>(null);
  // The column currently being dragged to reorder (drag handle = column header).
  const draggedColumnRef = useRef<string | null>(null);
  // The "create column" form, the ref is used to auto-scroll it into view when opened.
  const createColumnFormRef = useRef<HTMLDivElement | null>(null);
  // Flag: after a column is created, scroll the board to reveal it.
  const scrollNewColumnRef = useRef(false);
  const [dragOverColumnId, setDragOverColumnId] = useState<string | null>(null);

  const isFiltering =
    searchTerm.trim().length > 0 ||
    activeFilterLabel !== "" ||
    activePriorityFilter !== "" ||
    statusFilter !== "";

  // Reset Filters : clears every shared task filter (search, label, priority, status).
  const resetFilters = () => {
    setSearchTerm("");
    setActiveFilterLabel("");
    setActivePriorityFilter("");
    setStatusFilter("");
  };

  // When the "add task" form opens, ask its column to scroll to the bottom
  // so that the form (rendered at the end of the column) is immediately visible.
  useEffect(() => {
    if (addingTaskColId && addTaskFormRef.current) {
      const column = addTaskFormRef.current.closest(".lynvo-column");
      if (column) {
        column.scrollTo({ top: column.scrollHeight, behavior: "smooth" });
      }
    }
  }, [addingTaskColId]);

  // When the "create column" form opens, scroll the board horizontally so it is visible.
  useEffect(() => {
    if (isAddingColumn && createColumnFormRef.current) {
      createColumnFormRef.current.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "end" });
    }
  }, [isAddingColumn]);

  // After a new column is added to the board data, scroll the board to reveal it.
  useEffect(() => {
    if (scrollNewColumnRef.current && boardData) {
      scrollNewColumnRef.current = false;
      const board = document.querySelector(".lynvo-board");
      if (board) {
        board.scrollTo({ left: board.scrollWidth, behavior: "smooth" });
      }
    }
  }, [boardData]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const message = parseInboundMessage(event.data);
      if (!message) {return;}

      if (message.command === "loadData") {
        setBoardData(message.data);
        setIsSyncing(false);
        setRemotePending(Boolean(message.remotePending));
        setCodeLinkStates(message.codeLinkStates || {});
        setActiveIdentityId(message.activeIdentityId);
        if (message.completionColumns) {
          setCompletionColumns(message.completionColumns);
        }
        if (message.progressionColumns) {
          setProgressionColumns(message.progressionColumns);
        }
        if (message.dateFormat) {
          setDateFormat(message.dateFormat);
        }
        if (message.visiblePanels) {
          setVisiblePanels(message.visiblePanels);
        }
        if (message.inCodeEditingEnabled !== undefined) {
          setInCodeEditingEnabled(message.inCodeEditingEnabled);
        }
        if (message.taskView) {
          setTaskView(message.taskView);
        }
        // A (re)initialized webview applies the host's active-language bundle
        // before its first render, so that it never shows a stale seed language.
        if (message.bundle) {
          setWebviewLanguage(message.bundle, message.lang);
          setLangVersion((version) => version + 1);
        }
      }

      if (message.command === "identityResult") {
        if (!message.success && message.error) {
          setIdentityError(message.error);
        } else {
          setIdentityError("");
          // Reset the creation inputs and any in-progress name edit.
          // Keep the Add-Domain form OPEN (like after a deletion)
          // so that the user can keep adding / managing domains without reopening it.
          setDomainName("");
          setDomainInputType("text");
          setNewIdentityName("");
          setNewIdentityDomain("local");
          setNewIdentitySetActive(false);
          setEditingIdentityId(null);
        }
      }

      if (message.command === "setCodeLinkStates") {
        setCodeLinkStates(message.states);
      }

      if (message.command === "createTaskResult") {
        if (message.success) {
          setAddingTaskColId(null);
          setNewTaskTitle("");
          setNewTaskDesc("");
          setNewTaskLabels([]);
          setNewTaskPriority(DEFAULT_PRIORITY);
          setNewTaskDueDate("");
          setNewTaskError("");
        } else {
          setNewTaskError(message.error || "");
        }
      }

      if (message.command === "setRemotePending") {
        setRemotePending(message.pending);
      }

      if (message.command === "switchView") {
        setActiveView(message.view);
      }

      if (message.command === "setLanguage") {
        setWebviewLanguage(message.bundle, message.lang);
        setLangVersion((version) => version + 1);
      }
    };

    window.addEventListener("message", handleMessage);
    vscode.postMessage({ command: "requestData" });

    return () => window.removeEventListener("message", handleMessage);
  }, []);

  useEffect(() => {
    const handlePointerMove = (event: PointerEvent) => {
      const pan = mapPanRef.current;
      if (pan) {
        pan.moved = true;
        setMapPanOffset({
          x: pan.startOffsetX + event.clientX - pan.startX,
          y: pan.startOffsetY + event.clientY - pan.startY,
        });
        return;
      }

      const drag = mapDragRef.current;
      const canvas = mapCanvasRef.current;
      if (!drag || !canvas) {return;}

      const rect = canvas.getBoundingClientRect();
      const pointerX = (event.clientX - rect.left) / mapZoom;
      const pointerY = (event.clientY - rect.top) / mapZoom;
      const nextX = Math.max(70, Math.min(canvas.offsetWidth - 70, pointerX - drag.offsetX));
      const nextY = Math.max(70, Math.min(canvas.offsetHeight - 70, pointerY - drag.offsetY));
      drag.moved = true;
      setMapNodePositions((positions) => ({
        ...positions,
        [drag.taskId]: { x: nextX, y: nextY },
      }));
    };

    const handlePointerUp = () => {
      const pan = mapPanRef.current;
      mapPanRef.current = null;
      setIsMapPanning(false);
      // A click on the empty map background (a pan that never moved) deselects the node.
      if (pan && !pan.moved) {
        setSelectedMapTaskId(null);
      }

      const drag = mapDragRef.current;
      if (drag?.moved) {
        suppressMapClickRef.current = drag.taskId;
        window.setTimeout(() => {
          if (suppressMapClickRef.current === drag.taskId) {
            suppressMapClickRef.current = null;
          }
        }, 0);
      }
      mapDragRef.current = null;
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);

    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    };
  }, [mapZoom]);

  const sortedColumns = useMemo(
    () =>
      boardData
        ? Object.values(boardData.columns).sort((a, b) => a.position - b.position)
        : [],
    [boardData],
  );

  const tasks = useMemo(() => Object.values(boardData?.tasks || {}), [boardData]);

  // How many tasks are due on each local day (Calendar panel day-cell indicators).
  const tasksByDay = useMemo(() => {
    const map = new Map<number, number>();
    for (const task of Object.values(boardData?.tasks || {})) {
      if (typeof task.dueDate !== "number") {continue;}
      const key = startOfDayLocal(task.dueDate);
      map.set(key, (map.get(key) || 0) + 1);
    }
    return map;
  }, [boardData]);

  // Month options for the Calendar picker: the current month plus a year in each direction.
  const monthOptions = useMemo(() => {
    const now = new Date();
    const options: { year: number; month: number; label: string }[] = [];
    for (let offset = -12; offset <= 12; offset++) {
      const d = new Date(now.getFullYear(), now.getMonth() + offset, 1);
      options.push({
        year: d.getFullYear(),
        month: d.getMonth() + 1,
        label: d.toLocaleDateString(undefined, { month: "long", year: "numeric" }),
      });
    }
    return options;
  }, []);

  // Whether a column title matches the completionColumns setting (case-insensitive "includes");
  // those columns offer the "remove linked TODO comments" nudge, and their tasks are
  // excluded from the labels panel usage count.
  const isCompletionColumn = (title: string): boolean => {
    const lower = title.toLowerCase();
    return completionColumns.some((term) => {
      const needle = term.toLowerCase();
      return needle.length > 0 && lower.includes(needle);
    });
  };

  // Whether a column title matches the progressionColumns setting (case-insensitive "includes");
  // those columns' tasks are considered Active / In Progress for the Insights metrics.
  const isProgressColumn = (title: string): boolean => {
    const lower = title.toLowerCase();
    return progressionColumns.some((term) => {
      const needle = term.toLowerCase();
      return needle.length > 0 && lower.includes(needle);
    });
  };

  // Classify a task's current column into one of the three workflow states
  // (Backlog = neither, Progress = progressionColumns, Complete = completionColumns).
  const taskWorkflowState = (task: LynvoTask): "backlog" | "progress" | "complete" => {
    const col = boardData?.columns[task.status];
    if (!col) {return "backlog";}
    if (isCompletionColumn(col.title)) {return "complete";}
    if (isProgressColumn(col.title)) {return "progress";}
    return "backlog";
  };

  // First column (by position) that belongs to a given workflow state,
  // or undefined when no such column exists (the move button is then disabled).
  const firstColumnInState = (state: "backlog" | "progress" | "complete"): LynvoColumn | undefined => {
    for (const col of sortedColumns) {
      const complete = isCompletionColumn(col.title);
      const progress = isProgressColumn(col.title);
      if (state === "backlog" && !complete && !progress) {return col;}
      if (state === "progress" && progress) {return col;}
      if (state === "complete" && complete) {return col;}
    }
    return undefined;
  };

  // How many tasks reference each label (by id);
  // powers the labels panel usage count, and the "sort by usage" option.
  const labelUsage = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const task of Object.values(boardData?.tasks || {})) {
      const column = boardData?.columns?.[task.status];
      if (column && isCompletionColumn(column.title)) {
        continue;
      }
      for (const id of task.labelIds || []) {
        counts[id] = (counts[id] || 0) + 1;
      }
    }
    return counts;
  }, [boardData, completionColumns]);

  // How many identities carry each label as a skill (by label id);
  // the reserved All-Trade token is excluded (it is not a label).
  // Powers the labels panel "N users" usage and the Insights skills tube.
  const identitySkillUsage = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const identity of Object.values(boardData?.identities || {})) {
      for (const skill of identity.skills || []) {
        if (skill === ALL_TRADE_SKILL) {continue;}
        counts[skill] = (counts[skill] || 0) + 1;
      }
    }
    return counts;
  }, [boardData]);

  // Search + label filters, shared by every panel; the panels can then build
  // on this (e.g. the Eisenhower panel uses its quadrant as priority selector).
  const searchedTasks = useMemo(
    () =>
      tasks
        .filter(
          (task) =>
            !searchTerm ||
            task.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
            task.description.toLowerCase().includes(searchTerm.toLowerCase()),
        )
        .filter((task) => {
          if (activeFilterLabel === MY_SKILLS_FILTER) {
            // The active identity's skills: an All-Trade identity matches
            // every task; no active identity or no declared skills matches none.
            const identity = activeIdentityId
              ? boardData?.identities?.[activeIdentityId]
              : undefined;
            const skills = identity?.skills || [];
            return (
              skills.includes(ALL_TRADE_SKILL) ||
              (task.labelIds || []).some((labelId) => skills.includes(labelId))
            );
          }
          if (activeFilterLabel === NO_LABELS_FILTER) {
            return !task.labelIds || task.labelIds.length === 0;
          }
          return (
            !activeFilterLabel ||
            (task.labelIds && task.labelIds.includes(activeFilterLabel))
          );
        }),
    [activeFilterLabel, searchTerm, tasks, activeIdentityId, boardData],
  );

  const filteredTasks = useMemo(
    () =>
      searchedTasks.filter(
        (task) => !activePriorityFilter || task.priority === activePriorityFilter,
      ),
    [activePriorityFilter, searchedTasks],
  );

  const activityItems = useMemo(
    () =>
      Object.values(boardData?.activity || {}).sort(
        (a, b) => b.createdAt - a.createdAt,
      ),
    [boardData],
  );

  const activityTypes = useMemo(
    () => Array.from(new Set(activityItems.map((item) => item.type))).sort(),
    [activityItems],
  );

  // Resolve a stored actor reference (identity ID) to a display name.
  // Boards not migrated yet (or synced from an older Lynvo) may still carry
  // legacy `{ githubId, username }` objects; fall back to the legacy username.
  const actorDisplayName = (actor: unknown): string => {
    if (typeof actor === "string") {
      // Either we have a record of the identity, or it's a dangling ID after removal;
      // We show the removed identity with a Dagger symbol rather than fake-anonymous.
      return boardData?.identities?.[actor]?.displayName || `† ${actor}`;
    }
    if (actor && typeof actor === "object") {
      const username = (actor as { username?: unknown }).username;
      if (typeof username === "string" && username.trim() && username.toLowerCase() !== "unknown") {
        return username;
      }
    }
    return t("Anonymous");
  };

  // Presence entry lastSeenAt: the new shape is a plain timestamp;
  // the legacy shape is an object carrying lastSeenAt.
  const presenceLastSeenAt = (value: unknown): number | undefined => {
    if (typeof value === "number") {return value;}
    if (value && typeof value === "object") {
      const lastSeenAt = (value as { lastSeenAt?: unknown }).lastSeenAt;
      if (typeof lastSeenAt === "number") {return lastSeenAt;}
    }
    return undefined;
  };

  // Presence display name: resolve the identity, legacy username as fallback.
  const presenceDisplayName = (identityId: string, value: unknown): string => {
    const displayName = boardData?.identities?.[identityId]?.displayName;
    if (displayName) {return displayName;}
    if (value && typeof value === "object") {
      const username = (value as { username?: unknown }).username;
      if (typeof username === "string" && username.trim() && username.toLowerCase() !== "unknown") {
        return username;
      }
    }
    return identityId;
  };

  const activityUsers = useMemo(
    () =>
      Array.from(new Set(activityItems.map((item) => actorDisplayName(item.actor)))).sort(
        (a, b) => a.localeCompare(b),
      ),
    [activityItems, boardData],
  );

  const filteredActivityItems = useMemo(
    () =>
      activityItems
        .filter((item) => !activityTypeFilter || item.type === activityTypeFilter)
        .filter((item) => !activityUserFilter || actorDisplayName(item.actor) === activityUserFilter),
    [activityItems, activityTypeFilter, activityUserFilter, boardData],
  );

  const unresolvedConflicts = useMemo(
    () =>
      Object.values(boardData?.conflicts || {})
        .filter((conflict) => !conflict.resolved)
        .sort((a, b) => b.createdAt - a.createdAt),
    [boardData],
  );

  const syncStatus = boardData?.sync?.status || "idle";
  const syncColor =
    syncStatus === "synced"
      ? "#3fb950"
      : syncStatus === "failed" || syncStatus === "offline" || syncStatus === "conflict"
        ? "#f85149"
        : "#d29922";
  const activeUsers = useMemo(() => {
    const cutoff = Date.now() - 1000 * 60 * 5;
    const users = (boardData?.users || {}) as Record<string, unknown>;
    return Object.entries(users)
      .map(([identityId, value]) => ({ identityId, lastSeenAt: presenceLastSeenAt(value) }))
      .filter(
        (user): user is { identityId: string; lastSeenAt: number } =>
          typeof user.lastSeenAt === "number" && user.lastSeenAt >= cutoff,
      )
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  }, [boardData]);

  const metrics = useMemo(() => {
    const now = Date.now();
    const doneIds = sortedColumns
      .filter((col) => isCompletionColumn(col.title))
      .map((col) => col.id);
    const progressIds = sortedColumns
      .filter((col) => isProgressColumn(col.title))
      .map((col) => col.id);
    const completed = tasks.filter((task) => doneIds.includes(task.status)).length;
    const overdue = tasks.filter(
      (task) => task.dueDate && task.dueDate < now && !doneIds.includes(task.status),
    ).length;
    const stale = tasks.filter(
      (task) => now - task.updatedAt > 1000 * 60 * 60 * 24 * 7 && !doneIds.includes(task.status),
    ).length;

    return {
      total: tasks.length,
      completed,
      completionRate: tasks.length ? Math.round((completed / tasks.length) * 100) : 0,
      overdue,
      stale,
      inProgress: tasks.filter((task) =>
        progressIds.includes(task.status) && !doneIds.includes(task.status),
      ).length,
    };
  }, [tasks, sortedColumns, completionColumns, progressionColumns]);

  const triggerSync = () => {
    setIsSyncing(true);
    vscode.postMessage({ command: "syncBoard" });
  };

  const handleDragStart = (e: React.DragEvent, task: LynvoTask) => {
    if (editingTaskId === task.id) {
      e.preventDefault();
      return;
    }

    draggedTaskRef.current = task.id;
    draggedFromColumnRef.current = task.status;
    e.dataTransfer.setData("taskId", task.id);
  };

  const getColumnSortedTasks = (
    board: LynvoBoard,
    colId: string,
    excludedTaskId?: string,
  ) =>
    Object.values(board.tasks)
      .filter((task) => task.status === colId && task.id !== excludedTaskId)
      .sort((a, b) => (a.position ?? a.createdAt) - (b.position ?? b.createdAt));

  const handleDrop = (e: React.DragEvent, newStatus: string) => {
    e.preventDefault();
    if (!boardData) {return;}

    const taskId = draggedTaskRef.current;
    const sourceStatus = draggedFromColumnRef.current;
    const targetId = dragOverTaskRef.current;
    if (!taskId || !sourceStatus || !boardData.tasks[taskId]) {return;}

    const nextBoard: LynvoBoard = {
      ...boardData,
      tasks: { ...boardData.tasks },
    };

    nextBoard.tasks[taskId] = { ...nextBoard.tasks[taskId], status: newStatus };

    const targetTasks = getColumnSortedTasks(nextBoard, newStatus, taskId);
    const droppedTask = nextBoard.tasks[taskId];
    const targetIdx = targetTasks.findIndex((task) => task.id === targetId);

    if (targetIdx < 0) {
      targetTasks.push(droppedTask);
    } else {
      targetTasks.splice(targetIdx, 0, droppedTask);
    }

    const sourceTasks =
      sourceStatus === newStatus
        ? targetTasks
        : getColumnSortedTasks(nextBoard, sourceStatus, taskId);

    const updates = [
      ...targetTasks.map((task, idx) => ({
        id: task.id,
        status: newStatus,
        position: idx,
        isDraggedTask: task.id === taskId,
      })),
      ...(sourceStatus === newStatus
        ? []
        : sourceTasks.map((task, idx) => ({
            id: task.id,
            status: sourceStatus,
            position: idx,
          }))),
    ];

    updates.forEach((update) => {
      const task = nextBoard.tasks[update.id];
      if (!task) {return;}
      nextBoard.tasks[update.id] = {
        ...task,
        status: update.status,
        position: update.position,
      };
    });
    setBoardData(nextBoard);
    vscode.postMessage({ command: "reorderTasks", updates });
    draggedTaskRef.current = null;
    draggedFromColumnRef.current = null;
    dragOverTaskRef.current = null;
  };

  // Cycle the task card display (normal -> collapsed -> full -> normal).
  // The new view is applied locally right away and persisted by the host
  // into workspaceState so it survives a reload.
  const cycleTaskView = () => {
    const order: LynvoTaskView[] = ["collapsed", "normal", "full"];
    const next = order[(order.indexOf(taskView) + 1) % order.length];
    setTaskView(next);
    vscode.postMessage({ command: "switchTaskView", view: next });
  };

  const openAddTaskForm = (colId: string, dueDate?: number, priority?: Priority) => {
    setAddingTaskColId(colId);
    setNewTaskTitle("");
    setNewTaskDesc("");
    setNewTaskLabels([]);
    setNewTaskPriority(priority ?? DEFAULT_PRIORITY);
    setNewTaskDueDate(toDateInputValue(dueDate));
    setNewTaskError("");
  };

  // Calendar selection : a plain click selects a single day (or the Tray cell);
  // a Shift+click extends the selection to the range between the anchor day
  // and the clicked cell (inclusive). The Tray is always a single selection.
  const selectDayCell = (day: number, shift: boolean) => {
    if (day === TRAY_CELL_DAY) {
      setSelectedDay(TRAY_CELL_DAY);
      setSelectedDayEnd(0);
      return;
    }
    if (!shift || selectedDay === TRAY_CELL_DAY) {
      setSelectedDay(day);
      setSelectedDayEnd(0);
      return;
    }
    setSelectedDay(Math.min(selectedDay, day));
    setSelectedDayEnd(Math.max(selectedDay, day));
  };

  const submitNewTask = () => {
    if (!newTaskTitle.trim() || !addingTaskColId) {return;}

    // Tasks created from the Calendar / Eisenhower panels have no column of their own:
    // land them in the first column that is neither a completion nor a
    // progression column (the "backlog"); fall back to the host's default.
    let targetColId = addingTaskColId;
    if ( addingTaskColId === CALENDAR_CREATE_SENTINEL
      || addingTaskColId === EISENHOWER_CREATE_SENTINEL
      || addingTaskColId === MAP_CREATE_SENTINEL
    ) {
      targetColId = firstColumnInState("backlog")?.id || "";
    }

    vscode.postMessage({
      command: "createTask",
      title: newTaskTitle.trim(),
      description: newTaskDesc,
      targetColId,
      labelIds: newTaskLabels,
      priority: newTaskPriority,
      dueDate: fromDateInputValue(newTaskDueDate),
    });
    // Do NOT close the Task Creation here: wait for the createTaskResult message
    // so that a duplicate title keeps the form (and the user's draft) open.
  };

  // Quick "Add Task" row at the bottom of the Table panel.
  // The status defaults to the first column (leftmost on the board) when not specified.
  const submitQuickTask = () => {
    const title = quickTaskTitle.trim();
    if (!title) {return;}
    vscode.postMessage({
      command: "createTask",
      title,
      description: "",
      targetColId: quickTaskStatus || sortedColumns[0]?.id || "",
      labelIds: [],
      priority: quickTaskPriority,
      dueDate: fromDateInputValue(quickTaskDueDate),
      assigneeId: quickTaskAssignee || undefined,
    });
    // Rarely would the user want to add the same title twice in a row:
    // clear the input after each add.
    setQuickTaskTitle("");
    // The chosen due date is kept so the user can add several tasks for the same day
    // without re-picking it.
  };

  // Shared Create Task form, used at :
  // - the bottom of a Board column
  // - in the Calendar panel's tasks list
  const renderAddTaskForm = () => (
    <div ref={addTaskFormRef} style={{ marginTop: "15px", padding: "10px", backgroundColor: "var(--vscode-editor-background)", borderRadius: "6px", border: "1px solid var(--vscode-focusBorder)" }}>
      <input autoFocus placeholder={t("Task title...")} value={newTaskTitle} onChange={(e) => { setNewTaskTitle(e.target.value); if (newTaskError) { setNewTaskError(""); } }} style={{ width: "100%", marginBottom: "8px", padding: "5px", boxSizing: "border-box" }} />
      {newTaskError && (
        <div style={{ color: "var(--vscode-inputValidation-errorForeground, #f48771)", fontSize: "11px", marginBottom: "8px" }}>{newTaskError}</div>
      )}
      <textarea placeholder={t("Write a description of the task here")} value={newTaskDesc} onChange={(e) => setNewTaskDesc(e.target.value)} rows={2} style={{ width: "100%", marginBottom: "8px", padding: "5px", boxSizing: "border-box" }} />
      <div style={{ display: "flex", gap: "6px", marginBottom: "8px" }}>
        <select value={newTaskPriority} onChange={(e) => setNewTaskPriority(e.target.value as Priority)} style={{ flex: 1, padding: "6px" }}>
          {PRIORITY_NAMES_ORDERED.map((p) => (
            <option key={p} value={p}>{t(p)}</option>
          ))}
        </select>
        <input type="date" value={newTaskDueDate} onChange={(e) => setNewTaskDueDate(e.target.value)} style={{ flex: 1, padding: "6px" }} />
      </div>
      {renderLabelSelector(newTaskLabels, setNewTaskLabels)}
      <div style={{ display: "flex", gap: "5px" }}>
        <button onClick={() => setAddingTaskColId(null)} style={{ flex: 1 }}>{t("Cancel")}</button>
        <button onClick={submitNewTask} style={{ flex: 1, backgroundColor: "var(--vscode-button-background)", color: "white", border: "none" }}>{t("Save")}</button>
      </div>
    </div>
  );

  const startEditingTask = (task: LynvoTask) => {
    // A promoted task whose link is broken (file or marker gone)
    // can not be edited until it's fixed;
    // offer to convert it to a normal task instead.
    if (task.codeReference?.todoId && codeLinkStates[task.id] === "broken") {
      vscode.postMessage({ command: "convertBrokenTask", taskId: task.id });
      return;
    }
    setEditingTaskId(task.id);
    setEditTitle(task.title);
    setEditDesc(task.description);
    setEditLabelIds(task.labelIds || []);
    setEditPriority(task.priority);
    setEditDueDate(toDateInputValue(task.dueDate));
    setEditAssigneeId(task.assigneeId || "");
    // Seed the edit form's drafts with the task's current Checklist and Relations.
    // The existing items keep their id so the panel can diff them on Save.
    setDraftChecklistByTask((prev) => ({
      ...prev,
      [task.id]: (task.checklist || []).map((item) => ({ key: `c-${item.id}`, id: item.id, text: item.text, done: item.done })),
    }));
    // Seed the FULL relation set (own + derived `blocks`, schema 3.0.0)
    // so that the edit form can show and edit every edge the task participates in,
    // including `blocks` edges stored on the counterpart task.
    const seedRelations: Array<{ relationId: string; targetTaskId: string; type: LynvoTaskRelationType }> = boardData
      ? fullRelationsForTask(boardData, task.id).map((relation) => ({ relationId: relation.relationId, targetTaskId: relation.targetTaskId, type: relation.type }))
      : (task.relations || []).map((relation) => ({ relationId: relation.id, targetTaskId: relation.targetTaskId, type: relation.type }));
    setDraftRelationsByTask((prev) => ({
      ...prev,
      [task.id]: seedRelations.map((relation) => ({ key: `r-${relation.relationId}`, id: relation.relationId, targetTaskId: relation.targetTaskId, relationType: relation.type })),
    }));
    setChecklistDrafts((prev) => ({ ...prev, [task.id]: "" }));
    setRelationTargetByTask((prev) => ({ ...prev, [task.id]: "" }));
  };

  const saveEditTask = () => {
    if (!editingTaskId) {return;}

    const title = editTitle.trim();
    if (!title) {return;}

    const taskId = editingTaskId;
    const task = boardData?.tasks[taskId];
    
    const nextDueDate = fromDateInputValue(editDueDate);
    const draftChecklist = draftChecklistByTask[taskId] || [];
    const draftRelations = draftRelationsByTask[taskId] || [];

    const fieldsHasChanged =
      !task ||
      task.title !== title ||
      task.description !== editDesc ||
      task.priority !== editPriority ||
      JSON.stringify(task.labelIds || []) !== JSON.stringify(editLabelIds) ||
      (task.dueDate ?? null) !== (nextDueDate ?? null);

    // Checklist order is user-visible, so compare in order.
    const checklistHasChanged =
      JSON.stringify(draftChecklist.map((item) => [item.text.trim(), item.done])) !==
      JSON.stringify((task?.checklist || []).map((item) => [item.text, item.done]));

    const relationKey = (type: LynvoTaskRelationType, target: string) => `${type}|${target}`;
    // Compare against the task's FULL relation set (own + derived `blocks`),
    // so that a change to a derived `blocks` edge is detected (schema 3.0.0).
    const currentRelationKeys = (boardData ? fullRelationsForTask(boardData, taskId) : (task?.relations || []))
    .map((relation) => relationKey(relation.type, relation.targetTaskId)).sort().join("\n");

    const relationsHasChanged =
      draftRelations.map((relation) =>
        relationKey(relation.relationType, relation.targetTaskId)).sort().join("\n")
        !== currentRelationKeys;

    // Assignee may be the only change; include it so an assignee-only edit is not dropped.
    const assigneeHasChanged = (task?.assigneeId ?? undefined) !== (editAssigneeId || undefined);

    if (!fieldsHasChanged && !checklistHasChanged && !relationsHasChanged && !assigneeHasChanged) {
      setEditingTaskId(null);
      return;
    }

    // One atomic message: the panel writes the linked code comment once
    // with the full final content, and commits the board changes;
    // Cancel never sent anything.
    vscode.postMessage({
      command: "editTask",
      taskId,
      title,
      description: editDesc,
      labelIds: editLabelIds,
      priority: editPriority,
      dueDate: nextDueDate,
      checklist: draftChecklist.map(({ id, text, done }) => ({ id, text: text.trim(), done })),
      relations: draftRelations.map(({ targetTaskId, relationType }) => ({ targetTaskId, type: relationType })),
    });

    // Assignee is sent as a separate message so that the panel can handle it atomically.
    if (task && task.assigneeId !== (editAssigneeId || undefined)) {
      vscode.postMessage({
        command: "assignTask",
        taskId,
        identityId: editAssigneeId || undefined,
      });
    }

    setDraftChecklistByTask((prev) => ({ ...prev, [taskId]: [] }));
    setDraftRelationsByTask((prev) => ({ ...prev, [taskId]: [] }));
    setEditingTaskId(null);
  };

  const cancelEditTask = () => {
    if (editingTaskId) {
      setDraftChecklistByTask((prev) => ({ ...prev, [editingTaskId]: [] }));
      setDraftRelationsByTask((prev) => ({ ...prev, [editingTaskId]: [] }));
    }
    setEditingTaskId(null);
  };

  const getChecklistProgress = (task: LynvoTask) => {
    const checklist = task.checklist || [];
    const done = checklist.filter((item) => item.done).length;
    return { done, total: checklist.length };
  };

  // A task's relation count for badges:
  // own stored + derived `blocks` (schema 3.0.0),
  // matching what the relation lists display.
  const getRelationCount = (task: LynvoTask) =>
    boardData ? fullRelationsForTask(boardData, task.id).length
              : (task.relations || []).length;

  // --- Edit-form checklist drafts (committed atomically on Save) ---

  const updateDraftChecklistItem = (
    taskId: string,
    key: string,
    patch: { text?: string; done?: boolean },
  ) => {
    const items = (draftChecklistByTask[taskId] || []).map((item) =>
      item.key === key ? { ...item, ...patch } : item,
    );
    setDraftChecklistByTask((prev) => ({ ...prev, [taskId]: items }));
  };

  const removeDraftChecklistItem = (taskId: string, key: string) => {
    const items = (draftChecklistByTask[taskId] || []).filter((item) => item.key !== key);
    setDraftChecklistByTask((prev) => ({ ...prev, [taskId]: items }));
  };

  const addDraftChecklistItem = (taskId: string) => {
    const text = checklistDrafts[taskId]?.trim();
    if (!text) {return;}
    const item = {
      key: `c-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      text,
      done: false,
    };
    setDraftChecklistByTask((prev) => ({ ...prev, [taskId]: [...(prev[taskId] || []), item] }));
    setChecklistDrafts((prev) => ({ ...prev, [taskId]: "" }));
  };

  // --- Edit-form relation drafts (committed atomically on Save) ---

  const addDraftRelation = (taskId: string) => {
    const targetTaskId = relationTargetByTask[taskId];
    const relationType = relationTypeByTask[taskId] || "related";
    if (!targetTaskId || targetTaskId === taskId) {return;}

    const drafts = draftRelationsByTask[taskId] || [];
    const isDuplicate = drafts.some(
      (draft) => draft.targetTaskId === targetTaskId && draft.relationType === relationType,
    );
    if (isDuplicate) {
      setRelationTargetByTask((prev) => ({ ...prev, [taskId]: "" }));
      return;
    }

    const draft = {
      key: `r-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      targetTaskId,
      relationType,
    };
    setDraftRelationsByTask((prev) => ({ ...prev, [taskId]: [...drafts, draft] }));
    setRelationTargetByTask((prev) => ({ ...prev, [taskId]: "" }));
  };

  const removeDraftRelation = (taskId: string, key: string) => {
    const items = (draftRelationsByTask[taskId] || []).filter((item) => item.key !== key);
    setDraftRelationsByTask((prev) => ({ ...prev, [taskId]: items }));
  };

  const deleteTaskRelation = (ownerId: string, relationId: string) => {
    if (!boardData) {return;}
    // `ownerId` is the task that STORES the relation (the canonical owner).
    // For a derived `blocks` edge shown on another task,
    // this is that other task's `blocked-by` relation (schema 3.0.0 canonical model).
    const owner = boardData.tasks[ownerId];
    if (!owner) {return;}

    setBoardData({
      ...boardData,
      tasks: {
        ...boardData.tasks,
        [ownerId]: {
          ...owner,
          relations: (owner.relations || []).filter((relation) => relation.id !== relationId),
        },
      },
    });
    vscode.postMessage({
      command: "deleteTaskRelation",
      ownerId,
      relationId,
    });
  };

  const createTaskRelation = (
    taskId: string,
    targetTaskId: string,
    relationType: LynvoTaskRelationType,
  ) => {
    if (!boardData || taskId === targetTaskId) {return;}

    const sourceTask = boardData.tasks[taskId];
    const targetTask = boardData.tasks[targetTaskId];
    if (!sourceTask || !targetTask) {return;}

    // No-op when the pair is already linked in either direction
    // (own or derived `blocks`, schema 3.0.0 canonical model).
    if (hasRelationBetween(boardData, taskId, targetTaskId)) {return;}

    vscode.postMessage({
      command: "addTaskRelation",
      taskId,
      targetTaskId,
      relationType,
    });
  };

  // A plain click selects a node; a Ctrl/Cmd+click connects the already-selected node
  // to a second one with the selected operation (mapRelationMode), keeping the current
  // selection so that the user can add several connections in a row to the same node.
  const handleMapTaskClick = (taskId: string, connect: boolean) => {
    if (suppressMapClickRef.current === taskId) {
      suppressMapClickRef.current = null;
      return;
    }

    if (connect && selectedMapTaskId && selectedMapTaskId !== taskId) {
      createTaskRelation(selectedMapTaskId, taskId, mapRelationMode);
      return;
    }

    setSelectedMapTaskId(taskId);
  };

  // On the Map Panel, the Spacebar cycles the pending connection operation.
  // Alphabetical by relation type (blocked-by, duplicates, related),
  // matching the `!`, `=`, `&` mode buttons.
  const cycleMapRelationMode = () => {
    const order: LynvoTaskRelationType[] = ["blocked-by", "duplicates", "related"];
    setMapRelationMode((prev) => order[(order.indexOf(prev) + 1) % order.length]);
  };

  const updateMapZoom = (nextZoom: number) => {
    const clamped = clampMapZoom(nextZoom);
    if (clamped === mapZoom) {return;}
    // Zoom around the viewport center: keep the content point under the center
    // fixed while the zoom level changes (recomputing the pan offset to match).
    const viewport = mapViewportRef.current;
    if (viewport) {
      const rect = viewport.getBoundingClientRect();
      const contentX = (rect.width / 2 - mapPanOffset.x) / mapZoom;
      const contentY = (rect.height / 2 - mapPanOffset.y) / mapZoom;
      setMapPanOffset({
        x: rect.width / 2 - contentX * clamped,
        y: rect.height / 2 - contentY * clamped,
      });
    }
    // Animate the scale and the pan together (same curve, same duration),
    // so that the zoom glides anchored on the center instead of shaking.
    startZoomAnimation();
    setMapZoom(clamped);
  };

  const handleMapWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (!event.ctrlKey && !event.metaKey) {return;}

    event.preventDefault();
    // Smooth, proportional zoom: derive a multiplicative factor from the wheel delta
    // instead of a fixed step, so trackpad pinch gestures glide instead of jumping.
    // (deltaMode is normalized to pixels: a mouse wheel reports lines, a trackpad reports pixels.)
    const deltaScale = event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 100 : 1;
    const factor = Math.exp(-event.deltaY * deltaScale * 0.004);
    updateMapZoom(mapZoom * factor);
  };

  // Map keyboard shortcuts (Esc, Space, +, -, 0).
  // Attached at the window level (see keydown effect below) so that they work
  // no matter which element holds the focus while the Map panel is open.
  const handleMapKeyDown = (event: KeyboardEvent) => {
    // Esc deselects the currently selected node.
    if (event.key === "Escape") {
      event.preventDefault();
      setSelectedMapTaskId(null);
      return;
    }
    if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      updateMapZoom(mapZoom + mapZoomStep);
    }
    if (event.key === "-" || event.key === "_") {
      event.preventDefault();
      updateMapZoom(mapZoom - mapZoomStep);
    }
    if (event.key === "0") {
      event.preventDefault();
      updateMapZoom(1);
    }
    // Spacebar switches the pending connection operation (Add Duplicate / Add Related / Add BlockedBy).
    if (event.key === " ") {
      event.preventDefault();
      cycleMapRelationMode();
    }
  };

  // The Map shortcuts (Esc / Space / +, -, 0) apply while the Map panel is open,
  // regardless of which element holds focus - except inside text-entry fields,
  // where Space, +, - and 0 must be typed normally.
  // A ref keeps the window listener bound to the freshest handler closure
  // (zoom levels change on every interaction) without re-subscribing.
  const mapKeyDownRef = useRef<(event: KeyboardEvent) => void>(() => {});
  mapKeyDownRef.current = handleMapKeyDown;

  useEffect(() => {
    if (activeView !== "map") {return undefined;}

    const handleWindowKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable) {
          return;
        }
      }
      mapKeyDownRef.current(event);
    };

    window.addEventListener("keydown", handleWindowKeyDown);
    return () => window.removeEventListener("keydown", handleWindowKeyDown);
  }, [activeView]);

  // If a filter (or a deletion) removes the selected task from the Map's visible set,
  // we drop the selection: so that the user can only works with what is currently visible;
  // because, for example, connecting from an invisible node is bug-like confusing.
  useEffect(() => {
    if (activeView !== "map" || !selectedMapTaskId) {return;}
    const selected = boardData?.tasks[selectedMapTaskId];
    if (!selected) {
      setSelectedMapTaskId(null);
      return;
    }
    const isVisible =
      filteredTasks.some((task) => task.id === selected.id) &&
      (statusFilter === "" || selected.status === statusFilter);
    if (!isVisible) {
      setSelectedMapTaskId(null);
    }
  }, [activeView, selectedMapTaskId, filteredTasks, statusFilter, boardData]);

  const handleMapBackgroundPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const target = event.target;
    if (
      event.button !== 0 ||
      !(target instanceof Element) ||
      target.closest(".lynvo-map-node")
    ) {
      return;
    }

    // A pan must track the pointer one-to-one (1:1) :
    // so we drop the zoom animation in order for the panning to be instant.
    stopZoomAnimation();

    mapPanRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startOffsetX: mapPanOffset.x,
      startOffsetY: mapPanOffset.y,
      moved: false,
    };
    setIsMapPanning(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const toggleLabelSelection = (
    labelId: string,
    current: string[],
    setter: (val: string[]) => void,
  ) => {
    if (current.includes(labelId)) {setter(current.filter((id) => id !== labelId));}
    else {setter([...current, labelId]);}
  };

  const submitNewColumn = () => {
    if (!newColTitle.trim()) {return;}

    scrollNewColumnRef.current = true;
    vscode.postMessage({
      command: "createColumn",
      title: newColTitle.trim(),
      color: newColColor,
    });
    setIsAddingColumn(false);
    setNewColTitle("");
  };

  const startEditingColumn = (col: LynvoColumn) => {
    setEditingColId(col.id);
    setEditColTitle(col.title);
    setEditColColor(col.color);
  };

  const saveEditColumn = () => {
    if (!editColTitle.trim() || !editingColId) {return;}

    vscode.postMessage({
      command: "editColumn",
      colId: editingColId,
      title: editColTitle.trim(),
      color: editColColor,
    });
    setEditingColId(null);
  };

  const moveColumn = (colId: string, direction: "left" | "right") => {
    if (!boardData) {return;}

    const cols = [...sortedColumns];
    const idx = cols.findIndex((c) => c.id === colId);
    const swapIndex = direction === "left" ? idx - 1 : idx + 1;

    if (idx < 0 || swapIndex < 0 || swapIndex >= cols.length) {return;}

    const currentPosition = cols[idx].position;
    cols[idx].position = cols[swapIndex].position;
    cols[swapIndex].position = currentPosition;

    const updates = cols.map((c) => ({ id: c.id, position: c.position }));
    setBoardData({
      ...boardData,
      columns: Object.fromEntries(cols.map((c) => [c.id, c])),
    });
    vscode.postMessage({ command: "reorderColumns", updates });
  };

  // --- Column drag-and-drop (drag handle is the column header) ---
  const handleColumnDragStart = (e: React.DragEvent, colId: string) => {
    draggedColumnRef.current = colId;
    e.dataTransfer.setData("text/plain", `lynvo-column:${colId}`);
    e.dataTransfer.effectAllowed = "move";
  };

  const handleColumnDragEnd = () => {
    draggedColumnRef.current = null;
    setDragOverColumnId(null);
  };

  const handleColumnDrop = (targetColId: string) => {
    const sourceColId = draggedColumnRef.current;
    draggedColumnRef.current = null;
    setDragOverColumnId(null);
    if (!sourceColId || !boardData || sourceColId === targetColId) {return;}

    const cols = [...sortedColumns];
    const fromIdx = cols.findIndex((c) => c.id === sourceColId);
    const toIdx = cols.findIndex((c) => c.id === targetColId);
    if (fromIdx < 0 || toIdx < 0) {return;}

    const [moved] = cols.splice(fromIdx, 1);
    cols.splice(toIdx, 0, moved);

    const updates = cols.map((c, idx) => ({ id: c.id, position: idx }));
    setBoardData({
      ...boardData,
      columns: Object.fromEntries(cols.map((c) => [c.id, c])),
    });
    vscode.postMessage({ command: "reorderColumns", updates });
  };

  const getTasksByStatusFiltered = (status: string): LynvoTask[] => {
    if (!boardData || !boardData.tasks) {return [];}

    return filteredTasks
      .filter((task) => task.status === status)
      .sort((a, b) => (a.position ?? a.createdAt) - (b.position ?? b.createdAt));
  };

  const renderLabelSelector = (
    selected: string[],
    setter: (val: string[]) => void,
  ) => {
    if (!boardData || !boardData.labels) {return null;}

    return (
      <div style={{ display: "flex", gap: "5px", flexWrap: "wrap", marginBottom: "8px" }}>
        {Object.values(boardData.labels).map((label) => {
          const isSelected = selected.includes(label.id);
          return (
            <span
              key={label.id}
              onClick={() => toggleLabelSelection(label.id, selected, setter)}
              style={{
                padding: "2px 8px",
                borderRadius: "10px",
                fontSize: "10px",
                cursor: "pointer",
                backgroundColor: isSelected ? label.color : "transparent",
                color: isSelected ? "#fff" : label.color,
                border: `1px solid ${label.color}`,
              }}
            >
              {label.name}
            </span>
          );
        })}
      </div>
    );
  };

  const renderTaskCard = (task: LynvoTask) => {
    const isEditing = editingTaskId === task.id;
    const isCodeLinked = Boolean(task.codeReference?.todoId);
    // Accent color for the "linked to code" affordances: green when propagation
    // is on, blue when "Enable In-Code Editing" is off (link-only mode).
    const codeLinkAccent = inCodeEditingEnabled ? "var(--lynvo-code-link)" : "var(--lynvo-code-link-detached)";
    const isEdited = task.updatedAt - task.createdAt > 60000;
    const priority = task.priority;
    const dueDate = task.dueDate;
    const isOverdue = Boolean(dueDate && dueDate < Date.now());
    const checklistProgress = getChecklistProgress(task);
    // "Make it mine" : claim the task for the active identity. Greyed out when
    // there is no active identity, or when the task is already assigned to someone.
    const canClaimTask = Boolean(activeIdentityId) && !task.assigneeId;
    const claimTitle = !activeIdentityId
      ? t("Make it mine (no active identity)")
      : task.assigneeId
        ? t("Make it mine (already assigned)")
        : t("Make it mine");
    // Resolve an identity id to its "displayName@sourceId" label, or the id if it is dangling.
    // The label is truncated (21 chars + ellipsis) so that long names do not overflow the card.
    // The raw id would always be 20 chars, so below 21, no need to truncate it.
    const identityName = (id?: string, max?: number): string | undefined => {
      if (!id) {return undefined;}
      const identity = boardData?.identities?.[id];
      return identity
        ? truncateText(`${identity.displayName}@${identity.sourceId}`, max ?? 21)
        : `† ${id}`;
    };
    // List as targetable tasks only the ones that are not already
    // linked to this one in either direction (own or derived, schema 3.0.0),
    // and that are not already staged as a draft relation in this form.
    const pendingTargetIds = new Set((draftRelationsByTask[task.id] || []).map((draft) => draft.targetTaskId));
    const availableRelationTargets = tasks.filter(
      (candidate) =>
        candidate.id !== task.id &&
        !(boardData ? hasRelationBetween(boardData, task.id, candidate.id) : false) &&
        !pendingTargetIds.has(candidate.id),
    );

    return (
      <div
        className="lynvo-card"
        key={task.id}
        draggable={!isEditing}
        onDragStart={(e) => handleDragStart(e, task)}
        onDragEnter={(e) => {
          e.stopPropagation();
          dragOverTaskRef.current = task.id;
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          dragOverTaskRef.current = task.id;
        }}
        style={{ opacity: isFiltering ? 0.9 : 1 }}
      >
        {isEditing ? (
          <div>
            <input
              autoFocus
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              style={{ width: "100%", marginBottom: "8px", padding: "6px", boxSizing: "border-box", ...(isCodeLinked ? { outline: `2px solid ${codeLinkAccent}`, outlineOffset: "1px" } : {}) }}
            />
            <textarea
              placeholder={t("Write a description of the task here")}
              value={editDesc}
              onChange={(e) => setEditDesc(e.target.value)}
              rows={3}
              style={{ width: "100%", marginBottom: "8px", padding: "6px", boxSizing: "border-box", ...(isCodeLinked ? { outline: `2px solid ${codeLinkAccent}`, outlineOffset: "1px" } : {}) }}
            />
            <div style={{ display: "flex", gap: "6px", marginBottom: "8px" }}>
              <select
                value={editPriority}
                onChange={(e) => setEditPriority(e.target.value as Priority)}
                style={{ flex: 1, padding: "6px" }}
              >
                {PRIORITY_NAMES_ORDERED.map((p) => (
                  <option key={p} value={p}>{t(p)}</option>
                ))}
              </select>
              <input
                type="date"
                value={editDueDate}
                onChange={(e) => setEditDueDate(e.target.value)}
                style={{ flex: 1, padding: "6px" }}
              />
            </div>
            <div style={{ marginBottom: "8px" }}>
              <div style={{ fontSize: "11px", fontWeight: 700, marginBottom: "4px" }}>{t("Assignee")}</div>
              <select
                value={editAssigneeId}
                onChange={(e) => setEditAssigneeId(e.target.value)}
                style={{ width: "100%", padding: "6px", boxSizing: "border-box" }}
              >
                <option value="">{t("Unassigned")}</option>
                {Object.values(boardData?.identities || {})
                  .sort((a, b) => a.displayName.localeCompare(b.displayName))
                  .map((identity) => (
                    <option key={identity.id} value={identity.id}>
                      {`${identity.displayName}@${identity.sourceId}`}
                    </option>
                  ))}
              </select>
            </div>
            {renderLabelSelector(editLabelIds, setEditLabelIds)}
            <div style={{ borderTop: "1px solid var(--vscode-widget-border)", paddingTop: "8px", marginTop: "8px" }}>
              <div style={{ fontSize: "11px", fontWeight: 700, marginBottom: "6px" }}>{t("Checklist")}</div>
              {(draftChecklistByTask[task.id] || []).map((item) => (
                <div key={item.key} style={{ display: "flex", gap: "6px", alignItems: "center", marginBottom: "5px" }}>
                  <input
                    type="checkbox"
                    checked={item.done}
                    onChange={(e) =>
                      updateDraftChecklistItem(task.id, item.key, { done: e.target.checked })
                    }
                  />
                  <input
                    defaultValue={item.text}
                    onBlur={(e) =>
                      updateDraftChecklistItem(task.id, item.key, { text: e.target.value })
                    }
                    style={{ flex: 1, padding: "4px" }}
                  />
                  <button
                    className="icon-btn delete"
                    onClick={() => removeDraftChecklistItem(task.id, item.key)}
                  >
                    ×
                  </button>
                </div>
              ))}
              <div style={{ display: "flex", gap: "6px", marginTop: "6px" }}>
                <input
                  placeholder={t("Add checklist item...")}
                  value={checklistDrafts[task.id] || ""}
                  onChange={(e) =>
                    setChecklistDrafts({
                      ...checklistDrafts,
                      [task.id]: e.target.value,
                    })
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {addDraftChecklistItem(task.id);}
                  }}
                  style={{ flex: 1, padding: "5px" }}
                />
                <button
                  className="icon-btn"
                  style={iconButtonStyle}
                  onClick={() => addDraftChecklistItem(task.id)}
                  disabled={!(checklistDrafts[task.id] || "").trim()}
                  title={t("Add")}
                  aria-label={t("Add")}
                >
                  <PlusIcon />
                </button>
              </div>
            </div>
            <div style={{ borderTop: "1px solid var(--vscode-widget-border)", paddingTop: "8px", marginTop: "8px" }}>
              <div style={{ fontSize: "11px", fontWeight: 700, marginBottom: "6px" }}>{t("Relations")}</div>
              {(draftRelationsByTask[task.id] || []).map((relation) => {
                const target = boardData?.tasks[relation.targetTaskId];
                return (
                  <div key={relation.key} style={{ display: "flex", gap: "6px", alignItems: "center", marginBottom: "5px" }}>
                    <span style={{ fontSize: "10px", color: "var(--vscode-descriptionForeground)", minWidth: "72px" }}>
                      {relationLabels[relation.relationType]}
                    </span>
                    <span style={{ flex: 1, fontSize: "11px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {target?.title || t("Missing task")}
                    </span>
                    <button
                      className="icon-btn delete"
                      onClick={() => removeDraftRelation(task.id, relation.key)}
                    >
                      ×
                    </button>
                  </div>
                );
              })}
              <div style={{ display: "grid", gridTemplateColumns: "110px 1fr auto", gap: "6px" }}>
                <select
                  value={relationTypeByTask[task.id] || "related"}
                  onChange={(e) =>
                    setRelationTypeByTask({
                      ...relationTypeByTask,
                      [task.id]: e.target.value as LynvoTaskRelationType,
                    })
                  }
                  style={{ padding: "5px" }}
                >
                  {Object.entries(relationLabels).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
                <select
                  value={relationTargetByTask[task.id] || ""}
                  onChange={(e) =>
                    setRelationTargetByTask({
                      ...relationTargetByTask,
                      [task.id]: e.target.value,
                    })
                  }
                  style={{ padding: "5px", minWidth: 0 }}
                >
                  <option value="">{t("Select task...")}</option>
                  {availableRelationTargets.map((candidate) => (
                    <option key={candidate.id} value={candidate.id}>
                      {candidate.title}
                    </option>
                  ))}
                </select>
                <button
                  className="icon-btn"
                  style={iconButtonStyle}
                  onClick={() => addDraftRelation(task.id)}
                  disabled={!relationTargetByTask[task.id]}
                  title={t("Link")}
                  aria-label={t("Link")}
                >
                  <PlusIcon />
                </button>
              </div>
            </div>
            <div
              style={{
                display: "flex",
                gap: "10px",
                justifyContent: "flex-end",
                alignItems: "center",
                borderTop: "1px solid var(--vscode-widget-border)",
                marginTop: "12px",
                paddingTop: "10px",
              }}
            >
              {isCodeLinked && (
                <span
                  style={{
                    marginRight: "auto",
                    color: codeLinkAccent,
                    fontSize: "12px",
                    fontWeight: 700,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "5px",
                    cursor: "help",
                  }}
                  title={t("This task is linked to a TODO comment in your code. Editing the title or description here writes to that comment in place (unsaved changes are respected). If you edit the comment in the code instead, the link goes stale — click the chain icon next to the title to re-sync it back to the board.")}
                >
                  {t("Code Linked")}
                  <LinkIcon />
                </span>
              )}
              <button onClick={cancelEditTask}>{t("Cancel")}</button>
              <button
                onClick={saveEditTask}
                style={{
                  backgroundColor: isCodeLinked ? codeLinkAccent : "var(--vscode-button-background)",
                  color: "white",
                  border: "none",
                  padding: "4px 8px",
                }}
              >
                {t("Save")}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px", paddingBottom: "6px", borderBottom: "1px solid var(--lynvo-border, var(--vscode-panel-border, #3a3a3a))" }}>
              <div style={{ display: "flex", gap: "2px", alignItems: "center" }}>
                {(() => {
                  // Workflow state buttons : (Left, Middle, Right) = (Backlog, Progress, Complete).
                  // The task's current state stays in place, greyed out and underlined (the "cursor");
                  // clicking another state moves the task to that state's first matching column.
                  const state = taskWorkflowState(task);
                  const defs = [
                    { key: "backlog", icon: <LastTrackIcon />, column: firstColumnInState("backlog") },
                    { key: "progress", icon: <PlayIcon />, column: firstColumnInState("progress") },
                    { key: "complete", icon: <TickIcon />, column: firstColumnInState("complete") },
                  ];
                  return defs.map((def) => {
                    const isCurrent = def.key === state;
                    const title = isCurrent
                      ? t("Current state{0}", ` ${def.column?.title || ""}`)
                      : def.column
                        ? t("Move to{0}", ` ${def.column.title}`)
                        : t("No column for this status");
                    return (
                      <button
                        key={def.key}
                        type="button"
                        className="icon-btn"
                        style={{
                          ...iconButtonStyle,
                          opacity: def.column ? (isCurrent ? 0.5 : 1) : 0.3,
                          borderBottom: isCurrent && def.column ? "2px solid var(--vscode-focusBorder)" : "none",
                        }}
                        disabled={isCurrent || !def.column}
                        onClick={() => def.column && vscode.postMessage({ command: "updateTaskStatus", taskId: task.id, newStatus: def.column.id })}
                        title={title}
                        aria-label={title}
                      >
                        {def.icon}
                      </button>
                    );
                  });
                })()}
              </div>
              <div style={{ display: "flex", gap: "2px", alignItems: "center" }}>
                <span aria-hidden="true" style={{ width: "1px", height: "18px", margin: "0 3px", backgroundColor: "var(--lynvo-border, var(--vscode-panel-border, #3a3a3a))" }} />
                <button
                  type="button"
                  className="icon-btn"
                  style={{ ...iconButtonStyle, opacity: canClaimTask ? 1 : 0.3 }}
                  disabled={!canClaimTask}
                  onClick={() => vscode.postMessage({ command: "assignTask", taskId: task.id, identityId: activeIdentityId })}
                  title={claimTitle}
                  aria-label={claimTitle}
                >
                  <PickaxeIcon />
                </button>
                <span aria-hidden="true" style={{ width: "1px", height: "18px", margin: "0 3px", backgroundColor: "var(--lynvo-border, var(--vscode-panel-border, #3a3a3a))" }} />
                <button
                  type="button"
                  className="icon-btn"
                  style={iconButtonStyle}
                  onClick={() => vscode.postMessage({ command: "copyTaskId", taskId: task.id, title: task.title })}
                  title={t("Copy Task ID")}
                  aria-label={t("Copy Task ID")}
                >
                  <ClipboardIcon />
                </button>
                {isCodeLinked && (
                  <button
                    type="button"
                    className="icon-btn"
                    style={{
                      ...iconButtonStyle,
                      color:
                        codeLinkStates[task.id] === "broken"
                          ? "var(--lynvo-code-link-broken)"
                          : codeLinkStates[task.id] === "diverged"
                            ? "var(--lynvo-code-link-diverged)"
                            : codeLinkAccent,
                    }}
                    onClick={() => {
                      if (inCodeEditingEnabled && codeLinkStates[task.id] === "diverged") {
                        vscode.postMessage({ command: "relinkTodo", taskId: task.id });
                      }
                    }}
                    title={
                      codeLinkStates[task.id] === "broken"
                        ? t("Code link broken — use Edit to convert this task")
                        : !inCodeEditingEnabled
                          ? t("Linked to the code comment — in-code editing is disabled, so board changes are not propagated to the code.")
                          : codeLinkStates[task.id] === "diverged"
                            ? t("Code changed — click to copy it back to the board")
                            : t("Synced with the linked code comment")
                    }
                    aria-label={t("Code link")}
                  >
                    <LinkIcon />
                  </button>
                )}
                <button className="icon-btn" onClick={() => startEditingTask(task)} title={t("Edit")} aria-label={t("Edit")} style={iconButtonStyle}><EditIcon /></button>
                <button className="icon-btn delete" onClick={() => vscode.postMessage({ command: "deleteTask", taskId: task.id })} title={t("Delete")} aria-label={t("Delete")} style={{ ...iconButtonStyle, color: "var(--vscode-errorForeground)" }}><DeleteIcon /></button>
              </div>
            </div>

            <h4
              style={{
                margin: "0 0 8px 0",
                fontSize: "14px",
                color: "var(--vscode-editor-foreground)",
              }}
            >
              {task.title}
            </h4>

            <div style={{ display: "flex", gap: "6px", marginBottom: "8px", flexWrap: "wrap" }}>
              <span
                style={{
                  fontSize: "10px",
                  borderRadius: "10px",
                  padding: "2px 8px",
                  border: `1px solid ${priorityColors[priority]}`,
                  color: priorityColors[priority],
                }}
              >
                {t(priority).toUpperCase()}
              </span>
              {dueDate && (
                <span
                  style={{
                    fontSize: "10px",
                    borderRadius: "10px",
                    padding: "2px 8px",
                    border: `1px solid ${isOverdue ? "#f85149" : "var(--vscode-widget-border)"}`,
                    color: isOverdue ? "#f85149" : "var(--vscode-descriptionForeground)",
                  }}
                >
	                  {formatDateString(dueDate, dateFormat)}
                </span>
              )}
              {checklistProgress.total > 0 && (
                <span
                  style={{
                    fontSize: "10px",
                    borderRadius: "10px",
                    padding: "2px 8px",
                    border: "1px solid var(--vscode-widget-border)",
                    color: "var(--vscode-descriptionForeground)",
                  }}
                >
                  {t("{0}/{1} checks", checklistProgress.done, checklistProgress.total)}
                </span>
              )}
              {getRelationCount(task) > 0 && (
                <span
                  style={{
                    fontSize: "10px",
                    borderRadius: "10px",
                    padding: "2px 8px",
                    border: "1px solid var(--vscode-widget-border)",
                    color: "var(--vscode-descriptionForeground)",
                  }}
                >
                  {t("{0} links", getRelationCount(task))}
                </span>
              )}
            </div>

            {task.labelIds && task.labelIds.length > 0 && (
              <div style={{ display: "flex", gap: "4px", flexWrap: "wrap", marginBottom: "8px" }}>
                {task.labelIds.map((id) => {
                  const label = boardData?.labels?.[id];
                  if (!label) {return null;}
                  return (
                    <span
                      key={id}
                      style={{
                        backgroundColor: label.color,
                        color: "#fff",
                        padding: "2px 6px",
                        borderRadius: "8px",
                        fontSize: "10px",
                      }}
                    >
                      {label.name}
                    </span>
                  );
                })}
              </div>
            )}

            {taskView !== "collapsed" && task.codeReference && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                  marginBottom: "8px",
                  flexWrap: "wrap",
                }}
              >
                <div
                  onClick={() =>
                    vscode.postMessage({
                      command: "openCode",
                      filePath: task.codeReference!.filePath,
                      ...(task.codeReference!.todoId
                        ? { todoId: task.codeReference!.todoId }
                        : {
                            lineStart: task.codeReference!.lineStart,
                            lineEnd: task.codeReference!.lineEnd,
                          }),
                    })
                  }
                  style={{
                    fontSize: "10px",
                    backgroundColor: "var(--vscode-button-secondaryBackground)",
                    padding: "3px 6px",
                    borderRadius: "3px",
                    cursor: "pointer",
                    display: "inline-block",
                    color: "var(--vscode-button-secondaryForeground)",
                  }}
                  title={t("Open in editor")}
                >
                  {task.codeReference.filePath.split("/").pop()} ·{" "}
                  {task.codeReference.todoId
                    ? t("TODO")
                    : `L${task.codeReference.lineStart ?? "?"}`}
                </div>
                {task.codeReference.todoId && (
                  <button
                    onClick={() =>
                      vscode.postMessage({
                        command: "deleteTodoLine",
                        taskId: task.id,
                      })
                    }
                    style={{
                      fontSize: "10px",
                      cursor: "pointer",
                      border: "1px solid var(--vscode-input-border, transparent)",
                      backgroundColor: "var(--vscode-input-background)",
                      color: "var(--vscode-errorForeground)",
                      padding: "2px 6px",
                      borderRadius: "3px",
                    }}
                    title={t("Remove the TODO from the code (the task stays on the board)")}
                  >
                    {t("Remove In-Code")}
                  </button>
                )}
              </div>
            )}
            {taskView !== "collapsed" && (
              <div
                style={{
                  fontSize: "12px",
                  opacity: 0.85,
                  margin: "0 0 10px 0",
                  color: "var(--vscode-descriptionForeground)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "2px",
                }}
              >
                {renderRichText(task.description)}
              </div>
            )}
            {taskView !== "collapsed" && checklistProgress.total > 0 && (
              <div style={{ marginBottom: "10px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "10px", color: "var(--vscode-descriptionForeground)", marginBottom: "4px" }}>
                  <span>{t("Checklist")}</span>
                  <span>
                    {checklistProgress.done}/{checklistProgress.total}
                  </span>
                </div>
                <div style={{ height: "4px", backgroundColor: "var(--vscode-editor-inactiveSelectionBackground)", borderRadius: "999px", overflow: "hidden", marginBottom: "6px" }}>
                  <div
                    style={{
                      height: "100%",
                      width: `${Math.round((checklistProgress.done / checklistProgress.total) * 100)}%`,
                      backgroundColor: "var(--vscode-button-background)",
                    }}
                  />
                </div>
                {(task.checklist || []).slice(0, taskView === "full" ? (task.checklist || []).length : 3).map((item) => (
                  <div
                    key={item.id}
                    style={{
                      display: "flex",
                      gap: "6px",
                      alignItems: "center",
                      fontSize: "11px",
                      color: item.done
                        ? "var(--vscode-descriptionForeground)"
                        : "var(--vscode-foreground)",
                      textDecoration: item.done ? "line-through" : "none",
                      marginBottom: "3px",
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={item.done}
                      onChange={(e) =>
                        vscode.postMessage({
                          command: "updateChecklistItem",
                          taskId: task.id,
                          itemId: item.id,
                          done: e.target.checked,
                        })
                      }
                    />
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {item.text}
                    </span>
                  </div>
                ))}
                {taskView !== "full" && (task.checklist || []).length > 3 && (
                  <div style={{ fontSize: "10px", color: "var(--vscode-descriptionForeground)" }}>
                    +{t("{0} more", (task.checklist || []).length - 3)}
                  </div>
                )}
              </div>
            )}
            {taskView !== "collapsed" && boardData && fullRelationsForTask(boardData, task.id).length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: "4px", marginBottom: "10px" }}>
                {fullRelationsForTask(boardData, task.id).slice(0, taskView === "full" ? fullRelationsForTask(boardData, task.id).length : 3).map((relation) => {
                  const target = boardData?.tasks[relation.targetTaskId];
                  return (
                    <div
                      key={relation.relationId}
                      style={{
                        display: "grid",
                        gridTemplateColumns: "70px 1fr",
                        gap: "6px",
                        fontSize: "10px",
                        color: "var(--vscode-descriptionForeground)",
                        backgroundColor: "var(--vscode-editor-inactiveSelectionBackground)",
                        borderRadius: "4px",
                        padding: "4px 6px",
                      }}
                    >
                      <span>{relationLabels[relation.type]}</span>
                      <span style={{ color: "var(--vscode-foreground)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {target?.title || t("Missing task")}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
            {taskView === "full" ? (
              // Full view lists every identity/date field on its own headed line
              // (Assignee + Due, Created by, Last modified by) so that the several
              // "identity + date" rows do not get confused with each other.
              <div style={{ display: "flex", flexDirection: "column", gap: "10px", fontSize: "11px" }}>
                <div>
                  <div style={{ fontSize: "10px", fontWeight: 700, color: "var(--vscode-descriptionForeground)", marginBottom: "2px" }}>{t("Assignee")}</div>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: "10px" }}>
                    <span>{identityName(task.assigneeId, 39) || t("Unassigned")}</span>
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: "10px", fontWeight: 700, color: "var(--vscode-descriptionForeground)", marginBottom: "2px" }}>{t("Created by")}</div>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: "10px" }}>
                    <span>{identityName(task.createdBy) || t("Anonymous")}</span>
                    <span style={{ color: "var(--vscode-descriptionForeground)", whiteSpace: "nowrap" }}>{formatDateTime(task.createdAt, dateFormat)}</span>
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: "10px", fontWeight: 700, color: "var(--vscode-descriptionForeground)", marginBottom: "2px" }}>{t("Last modified by")}</div>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: "10px" }}>
                    <span>{identityName(task.lastModifiedBy) || t("Anonymous")}</span>
                    <span style={{ color: "var(--vscode-descriptionForeground)", whiteSpace: "nowrap" }}>{formatDateTime(task.updatedAt, dateFormat)}</span>
                  </div>
                </div>
              </div>
            ) : (
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  fontSize: "10px",
                  opacity: 0.75,
                  color: "var(--vscode-textLink-foreground)",
                }}
              >
                <span>
                  {task.assigneeId
                    ? identityName(task.assigneeId)
                    : t("Unassigned")}
                </span>
                <div style={{ textAlign: "right", color: "var(--vscode-descriptionForeground)" }}>
                  {taskView === "collapsed" ? (
                    dueDate ? <div>{formatDateString(dueDate, dateFormat)}</div> : null
                  ) : (
                    <>
                      <div>{formatDateTime(task.createdAt, dateFormat)}</div>
                      {isEdited && <div>✎ {formatDateTime(task.updatedAt, dateFormat)}</div>}
                    </>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    );
  };

  const renderLabelsManager = () => {
    const allLabels = boardData?.labels ? Object.values(boardData.labels) : [];
    const usageOf = (labelId: string) => labelUsage[labelId] || 0;
    const sortedLabels = [...allLabels].sort((a, b) => {
      let cmp =
        labelsSortKey === "usage"
          ? usageOf(a.id) - usageOf(b.id)
          : a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
      if (cmp === 0) {
        cmp = a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
      }
      return labelsSortAsc ? cmp : -cmp;
    });

    // Case-insensitive duplicate check. `excludeId` lets the rename flow ignore
    // the label being edited, so re-saving the same name is still allowed.
    const nameExists = (name: string, excludeId?: string) =>
      allLabels.some(
        (label) => label.id !== excludeId && label.name.toLowerCase() === name.toLowerCase(),
      );

    // Validate Label name :
    // - we want to encourage Label names to be small and compact tokens,
    // - spaces would make parsing `#skill:` more difficult
    // - `#` is the reserved metatag prefix
    const hasForbiddenLabelChars = (name: string): boolean =>
      /\s/.test(name) || name.includes("#");

    const startEditingLabel = (label: LynvoLabel) => {
      setEditingLabelId(label.id);
      setEditLabelName(label.name);
      setEditLabelColor(label.color);
      setLabelError(null);
    };

    const saveLabelEdit = () => {
      if (!editingLabelId || !editLabelName.trim()) {return;}
      // Enforcing small or compacted name. Make `#skill:` search easier to handle.
      if (hasForbiddenLabelChars(editLabelName.trim())) {
        setLabelError(t("Label names cannot contain spaces or the # symbol."));
        return;
      }
      if (nameExists(editLabelName.trim(), editingLabelId)) {
        setLabelError(t("A label with this name already exists."));
        return;
      }
      vscode.postMessage({
        command: "updateLabel",
        labelId: editingLabelId,
        name: editLabelName.trim(),
        color: editLabelColor,
      });
      setEditingLabelId(null);
      setLabelError(null);
    };

    const createNewLabel = () => {
      if (!newLabelName.trim()) {return;}
      // Enforcing small or compacted name. Make `#skill:` search easier to handle.
      if (hasForbiddenLabelChars(newLabelName.trim())) {
        setLabelError(t("Label names cannot contain spaces or the # symbol."));
        return;
      }
      if (nameExists(newLabelName.trim())) {
        setLabelError(t("A label with this name already exists."));
        return;
      }
      vscode.postMessage({ command: "createLabel", name: newLabelName.trim(), color: newLabelColor });
      setNewLabelName("");
      setLabelError(null);
    };

    return (
      <div style={{ ...panelsUniformBackgroundShape, display: "flex", flex: "1 1 0px", flexDirection: "column", minHeight: 0, padding: "20px" }}>
        <div style={{ alignItems: "center", display: "flex", justifyContent: "space-between", marginBottom: "16px" }}>
          <h2 style={{ margin: 0 }}>{t("Manage Labels")}</h2>
          <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
            <select
              value={labelsSortKey}
              onChange={(e) => setLabelsSortKey(e.target.value as "name" | "usage")}
              style={{ padding: "4px" }}
              aria-label={t("Sort labels by")}
            >
              <option value="name">{t("Name")}</option>
              <option value="usage">{t("Usage")}</option>
            </select>
            <button
              className="icon-btn"
              style={iconButtonStyle}
              onClick={() => setLabelsSortAsc((value) => !value)}
              title={
                labelsSortKey === "usage"
                  ? labelsSortAsc
                    ? t("Least used first")
                    : t("Most used first")
                  : labelsSortAsc
                    ? t("Sort: A to Z")
                    : t("Sort: Z to A")
              }
              aria-label={t("Toggle label sort order")}
            >
              <SortIcon direction={labelsSortAsc ? "asc" : "desc"} />
            </button>
          </div>
        </div>

        <div style={{ fontSize: "11px", color: "var(--vscode-descriptionForeground)", marginBottom: "12px" }}>
          {t("Label names must be a single word or a compact token (e.g. UI, R&D, CI-CD). Spaces and the # symbol are not allowed.")}
          <br/>
          {t("Only labels currently in use are counted. See Completion Columns setting.")}
        </div>

        {labelError && (
          <div style={{ marginBottom: "12px", fontSize: "12px", color: "var(--vscode-errorForeground)" }}>
            {labelError}
          </div>
        )}

        <div
          style={{
            flex: "1 1 auto",
            minHeight: 0,
            overflowY: "auto",
            overflowX: "auto",
            border: "1px solid var(--vscode-widget-border)",
            borderRadius: "6px",
          }}
        >
          {/* Keeps the rows at a usable width on narrow windows:
              the container above then scrolls horizontally instead of squashing. */}
          <div style={{ minWidth: "480px" }}>
          {allLabels.length === 0 && (
            <div style={{ padding: "16px", color: "var(--vscode-descriptionForeground)" }}>
              {t("No labels yet. Add one below.")}
            </div>
          )}

          {sortedLabels.map((label) => {
            const isEditing = editingLabelId === label.id;
            return (
              <div
                key={label.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "10px",
                  padding: "10px 12px",
                  borderBottom: "1px solid var(--vscode-widget-border)",
                }}
              >
                {isEditing ? (
                  <>
                    <input
                      type="color"
                      value={editLabelColor}
                      onChange={(e) => setEditLabelColor(e.target.value)}
                      title={t("Pick label color")}
                      aria-label={t("Pick label color")}
                    />
                    <input
                      value={editLabelName}
                      onChange={(e) => {
                        setEditLabelName(e.target.value);
                        setLabelError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {saveLabelEdit();}
                      }}
                      style={{ flex: 1, padding: "5px" }}
                      aria-label={t("Label name")}
                    />
                    <button className="icon-btn" style={iconButtonStyle} onClick={saveLabelEdit} disabled={hasForbiddenLabelChars(editLabelName.trim())} title={t("Save")} aria-label={t("Save")}><SaveIcon /></button>
                    <button className="icon-btn" style={iconButtonStyle} onClick={() => setEditingLabelId(null)} title={t("Cancel")} aria-label={t("Cancel")}>×</button>
                  </>
                ) : (
                  <>
                    <span
                      style={{
                        width: "16px",
                        height: "16px",
                        borderRadius: "50%",
                        backgroundColor: label.color,
                        flexShrink: 0,
                        display: "inline-block",
                      }}
                      aria-hidden="true"
                    />
                    <span style={{ flex: 1 }}>{label.name}</span>
                    <span style={{ fontSize: "11px", color: "var(--vscode-descriptionForeground)", whiteSpace: "nowrap" }}>
                      {t("{0} tasks", usageOf(label.id))} · {t("{0} users", identitySkillUsage[label.id] || 0)}
                    </span>
                    <button className="icon-btn" style={iconButtonStyle} onClick={() => startEditingLabel(label)} title={t("Edit")} aria-label={t("Edit")}><EditIcon /></button>
                    <button
                      className="icon-btn delete"
                      style={{ ...iconButtonStyle, color: "var(--vscode-errorForeground)" }}
                      onClick={() => vscode.postMessage({ command: "deleteLabel", labelId: label.id })}
                      title={t("Delete")}
                      aria-label={t("Delete")}
                    >
                      <DeleteIcon />
                    </button>
                  </>
                )}
              </div>
            );
          })}

          {/* Creation field — always the last line */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "10px",
              padding: "10px 12px",
              borderTop: allLabels.length > 0 ? "1px solid var(--vscode-widget-border)" : "none",
            }}
          >
            <input
              type="color"
              value={newLabelColor}
              onChange={(e) => setNewLabelColor(e.target.value)}
              title={t("Pick label color")}
              aria-label={t("Pick label color")}
            />
            <input
              placeholder={t("New label name...")}
              value={newLabelName}
              onChange={(e) => {
                setNewLabelName(e.target.value);
                setLabelError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {createNewLabel();}
              }}
              style={{ flex: 1, padding: "5px" }}
            />
            <button
              className="icon-btn"
              style={iconButtonStyle}
              onClick={createNewLabel}
              disabled={!newLabelName.trim() || hasForbiddenLabelChars(newLabelName.trim())}
              title={t("Create Label")}
              aria-label={t("Create Label")}
            >
              <PlusIcon />
            </button>
          </div>
          </div>
        </div>
      </div>
    );
  };

  // Calendar panel: a month grid (day numbers only) on the left,
  // and a scrollable tasks list for the selected day on the right.
  // Reuses renderTaskCard and the shared Create Task form.
  const renderCalendarView = () => {
    if (!boardData) {return null;}

    const isTrayCell = selectedDay === TRAY_CELL_DAY;

    // Selection : a single day (selectedDayEnd === 0), or the inclusive range
    // selectedDay .. selectedDayEnd (both start-of-day timestamps).
    const lastSelectedDay = selectedDayEnd > 0 ? selectedDayEnd : selectedDay;
    const selectionEndExclusive = (() => {
      const end = new Date(lastSelectedDay);
      end.setDate(end.getDate() + 1);
      return end.getTime();
    })();

    // A selection reaching into the past hosts overdue tasks : the nudge below
    // proposes to clear the past due dates so that the tasks move into the
    // "no due date space" (Tray).
    const isPastDay = !isTrayCell && selectedDay < startOfDayLocal(Date.now());

    // The status filter is applied once, up front, so that the tasks list,
    // the day-cell badges, and the Tray badge all reflect the same filtered set.
    const statusFiltered = filteredTasks.filter(
      (task) => statusFilter === "" || task.status === statusFilter,
    );

    // Tasks shown in the right pane: those of the selected day,
    // or the tasks with no due date when the Tray Cell is selected;
    // the search / labels / priorities / statuses filters apply here too.
    const tasksOfTheDay = statusFiltered
      .filter((task) =>
        isTrayCell
          ? typeof task.dueDate !== "number"
          : typeof task.dueDate === "number" &&
            task.dueDate >= selectedDay &&
            task.dueDate < selectionEndExclusive,
      )
      .sort((a, b) => (a.position ?? a.createdAt) - (b.position ?? b.createdAt));

    // Filtered per-day counts: the cell indicators reflect the results
    // from the active filters, not the absolute task counts.
    const filteredByDay = new Map<number, number>();
    for (const task of statusFiltered) {
      if (typeof task.dueDate !== "number") {continue;}
      const key = startOfDayLocal(task.dueDate);
      filteredByDay.set(key, (filteredByDay.get(key) || 0) + 1);
    }

    // Fixed 7-column grid, containing :
    // - The tray cell at index 0,
    // - then 1..N days of the month, 
    // - then the first days of the next month (fill the remaining cells, dimmed).
    // 34 total cells cover every month (28-31 days), so all days stay reachable.
    const daysInMonth = new Date(calendarYear, calendarMonth, 0).getDate();
    const totalCells = 34;
    const cells = [
      {
          day: TRAY_CELL_DAY,
          ts: 0,
          inMonth: false,
      },
      ...Array.from({ length: totalCells }, (_, i) => {
        const d = new Date(calendarYear, calendarMonth - 1, 1 + i);
        return {
          day: d.getDate(),
          ts: startOfDayLocal(d.getTime()),
          inMonth: i < daysInMonth,
        };
      })
    ];

    // How many (filtered) tasks have no due date (for countBadge indicator on the Tray cell).
    const noDueDateCount = statusFiltered.filter((task) => typeof task.dueDate !== "number").length;

    const monthValue = `${calendarYear}-${calendarMonth}`;
    const onMonthChange = (value: string) => {
      const [year, month] = value.split("-").map(Number);
      if (Number.isFinite(year) && Number.isFinite(month)) {
        setCalendarYear(year);
        setCalendarMonth(month);
      }
    };

    // Step to the previous / next month, clamped to the range the picker offers.
    const stepCalendarMonth = (delta: number) => {
      const now = new Date();
      const offset = (calendarYear - now.getFullYear()) * 12 + (calendarMonth - 1 - now.getMonth());
      const next = Math.min(12, Math.max(-12, offset + delta));
      const d = new Date(now.getFullYear(), now.getMonth() + next, 1);
      setCalendarYear(d.getFullYear());
      setCalendarMonth(d.getMonth() + 1);
    };

    // Horizontal swipe (trackpad gesture) changes the month.
    // Guarded so that it never steals a real horizontal scroll (the panel scrolls
    // horizontally when the window is narrow), a pinch-zoom, or a vertical gesture.
    const handleCalendarSwipe = (e: React.WheelEvent<HTMLDivElement>) => {
      if (e.ctrlKey || e.metaKey) {return;}
      const root = calendarRootRef.current;
      if (!root || root.scrollWidth > root.clientWidth + 1) {return;}
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) || Math.abs(e.deltaX) < 20) {return;}
      const now = Date.now();
      if (now - calendarSwipeRef.current < 350) {return;}
      calendarSwipeRef.current = now;
      stepCalendarMonth(e.deltaX > 0 ? 1 : -1);
    };

    const formatDay = (ts: number) =>
      new Date(ts).toLocaleDateString(undefined, {
        weekday: "long",
        year: "numeric",
        month: "long",
        day: "numeric",
      });
    const tasksListHeaderLabel = isTrayCell
      ? t("No due date")
      : selectedDayEnd > 0
        ? `${formatDay(selectedDay)} — ${formatDay(selectedDayEnd)}`
        : formatDay(selectedDay);

    // The edit / create forms temporarily replace the whole task list.
    const editingTask = editingTaskId ? boardData.tasks[editingTaskId] : undefined;
    const creatingInCalendar = addingTaskColId === CALENDAR_CREATE_SENTINEL;

    // Drop a task card onto a day cell to change its due date (or clear it onto #0).
    const dropTaskOnDay = (e: React.DragEvent, dueDate: number | undefined) => {
      e.preventDefault();
      const taskId = draggedTaskRef.current;
      if (!taskId) {return;}
      draggedTaskRef.current = null;
      vscode.postMessage({ command: "setTaskDueDate", taskId, dueDate });
    };

    return (
      <div ref={calendarRootRef} onWheel={handleCalendarSwipe}
          style={{ ...panelsUniformBackgroundShape, alignItems: "stretch", display: "flex", gap: "16px", height: "100%", minHeight: 0, overflowX: "auto" }}
      >
        <div style={{ flex: "7 1 0px", minWidth: "320px", display: "flex", flexDirection: "column", gap: "10px" }}>
          <div className="lynvo-actions">
            <div className="lynvo-filters">
              <FilterSearch value={searchTerm} onChange={setSearchTerm} />
              <FilterLabels value={activeFilterLabel} onChange={setActiveFilterLabel} labels={Object.values(boardData.labels ?? {})} />
              <FilterPriorities value={activePriorityFilter} onChange={setActivePriorityFilter} />
              <FilterStatuses value={statusFilter} onChange={setStatusFilter} columns={sortedColumns} />
              <FilterReset onReset={resetFilters} disabled={!isFiltering} />
            </div>
          </div>
          <div style={{ flex: 1, minHeight: "120px", display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gridAutoRows: "1fr", gap: "6px" }}>
            {/* The Tray cell at day cell #0: hosts every task without a due date. */}
            <button
              type="button"
              onClick={(e) => selectDayCell(TRAY_CELL_DAY, e.shiftKey)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => dropTaskOnDay(e, undefined)}
              style={{
                border: cellBorder(isTrayCell),
                borderRadius: "6px",
                padding: "4px",
                minHeight: "40px",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                opacity: isTrayCell ? 1 : 0.45,
                cursor: "pointer",
                background: `url("data:image/svg+xml,${encodeURIComponent(renderToStaticMarkup(<TrayIcon />))}")`,
                backgroundRepeat: "no-repeat",
                backgroundPosition: "center",
                backgroundSize: "contain"
              }}
              title={t("No due date")}
              aria-label={t("No due date")}
            >
              {noDueDateCount > 0 && countBadge(noDueDateCount)}
            </button>
            {cells.slice(1).map((cell) => {
              const count = filteredByDay.get(cell.ts) || 0;
              const isSelected = cell.ts >= selectedDay && cell.ts <= lastSelectedDay;
              // The current day gets a subtle tint so the user has a visual anchor.
              const isToday = cell.ts === startOfDayLocal(Date.now());
              return (
                <button
                  key={cell.ts}
                  type="button"
                  onClick={(e) => selectDayCell(cell.ts, e.shiftKey)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => dropTaskOnDay(e, cell.ts)}
                  style={{
                    position: "relative",
                    border: cellBorder(isSelected),
                    backgroundColor: isToday ? "var(--lynvo-calendar-day)" : undefined,
                    borderRadius: "6px",
                    padding: "4px",
                    minHeight: "40px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    opacity: cell.inMonth ? 1 : 0.45,
                    cursor: "pointer",
                  }}
                >
                  <span style={{ position: "absolute", top: "3px", right: "6px", fontSize: "12px" }}>{cell.day}</span>
                  {count > 0 && countBadge(count)}
                </button>
              );
            })}
          </div>
          <div style={{ display: "flex", gap: "10px", alignItems: "center", flexWrap: "wrap" }}>
            <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
              <button type="button" className="icon-btn" onClick={() => stepCalendarMonth(-1)} title={t("Previous month")} aria-label={t("Previous month")} style={iconButtonStyle}>‹</button>
              <select value={monthValue} onChange={(e) => onMonthChange(e.target.value)} style={{ padding: "6px" }}>
                {monthOptions.map((option) => (
                  <option key={`${option.year}-${option.month}`} value={`${option.year}-${option.month}`}>
                    {option.label}
                  </option>
                ))}
              </select>
              <button type="button" className="icon-btn" onClick={() => stepCalendarMonth(1)} title={t("Next month")} aria-label={t("Next month")} style={iconButtonStyle}>›</button>
            </div>
            <div style={{ color: "var(--vscode-descriptionForeground)", fontSize: "12px" }}>
              {t("You can drag-and-drop a task between cells and the Tasks View column.")}
            </div>
          </div>
        </div>

        <div
          style={{
            flex: "3 1 0px",
            minWidth: "240px",
            display: "flex",
            flexDirection: "column",
            border: "1px solid var(--lynvo-border, var(--vscode-panel-border, #3a3a3a))",
            borderRadius: "8px",
            minHeight: 0,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              padding: "10px",
              borderBottom: "1px solid var(--lynvo-border, var(--vscode-panel-border, #3a3a3a))",
            }}
          >
            <h3 style={{ margin: 0, fontSize: "14px", flex: 1, minWidth: "0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{tasksListHeaderLabel}</h3>
            <div style={{ display: "flex", gap: "5px", alignItems: "center", flexShrink: 0 }}>
              {/* When opening the Add Task Form : 
                * We use the sentinel "column" to mark that the form is not attached to a board column.
                * And we prefill the due date with the currently selected day - main feature of the Calendar panel.
                */}
              <button type="button" className="icon-btn" onClick={() => openAddTaskForm(CALENDAR_CREATE_SENTINEL, selectedDay)} title={t("Add task")} aria-label={t("Add task")} style={iconButtonStyle}><PlusIcon /></button>
              <button type="button" className="icon-btn" onClick={() => vscode.postMessage({ command: "clearDayTasks", day: selectedDay, dayEnd: selectedDayEnd > 0 ? selectedDayEnd : undefined })} title={t("Remove all tasks")} aria-label={t("Remove all tasks")} style={iconButtonStyle}><BroomIcon /></button>
              <button type="button" className="icon-btn" onClick={cycleTaskView} title={t("Switch task view (currently {0})", taskView === "collapsed" ? t("Collapsed view") : taskView === "full" ? t("Full view") : t("Normal view"))} aria-label={t("Switch task view")} style={iconButtonStyle}><EyeIcon /></button>
            </div>
          </div>
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "10px" }}>
            {editingTask ? (
              renderTaskCard(editingTask)
            ) : creatingInCalendar ? (
              renderAddTaskForm()
            ) : tasksOfTheDay.length === 0 ? (
              <div style={{ opacity: 0.6, padding: "10px" }}>
                { t("No tasks for this day under the specified filters.") }
                <div>{t("You can add a task with the Plus button.")}</div>
              </div>
            ) : (
              <>
                {isPastDay && (
                  <div
                    style={{
                      marginBottom: "10px",
                      padding: "8px 10px",
                      borderRadius: "6px",
                      border: "1px dashed var(--vscode-charts-yellow)",
                      background: "var(--vscode-inputValidation-warningBackground, transparent)",
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                      flexWrap: "wrap",
                      fontSize: "11px",
                    }}
                  >
                    <span style={{ flex: 1, minWidth: "140px" }}>{t("These tasks are past due. Remove their due date to move them into the Tray.")}</span>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => vscode.postMessage({ command: "clearDayDueDates", day: selectedDay, dayEnd: selectedDayEnd > 0 ? selectedDayEnd : undefined })}
                      title={t("Remove due dates")}
                      aria-label={t("Remove due dates")}
                      style={iconButtonStyle}
                    >
                      <TrayIcon />
                    </button>
                  </div>
                )}
                {tasksOfTheDay.map(renderTaskCard)}
              </>
            )}
          </div>
        </div>
      </div>
    );
  };

  // Eisenhower panel: a 2x2 priority quadrant on the left
  // (each cell shows the filtered count of tasks of that priority),
  // and a scrollable tasks list for the selected priority on the right.
  // Reuses renderTaskCard and the shared Create Task form.
  const renderEisenhowerView = () => {
    if (!boardData) {return null;}

    // Base list: search + label filters (shared across panels), then the status filter.
    // The quadrant is the priority selector itself, so there is no priority dropdown here.
    const tasksOfThePriority = searchedTasks
      .filter((task) => statusFilter === "" || task.status === statusFilter)
      .filter((task) => task.priority === selectedPriority)
      .sort((a, b) => (a.position ?? a.createdAt) - (b.position ?? b.createdAt));

    // Filtered per-priority counts: the cell indicators reflect the results
    // from the active filters, not the absolute task counts.
    const countByPriority = new Map<Priority, number>();
    for (const task of searchedTasks) {
      if (statusFilter !== "" && task.status !== statusFilter) {continue;}
      const key = task.priority;
      countByPriority.set(key, (countByPriority.get(key) || 0) + 1);
    }

    // The edit / create forms temporarily replace the whole task list.
    const editingTask = editingTaskId ? boardData.tasks[editingTaskId] : undefined;
    const creatingInEisenhower = addingTaskColId === EISENHOWER_CREATE_SENTINEL;

    // Drop a task card onto a quadrant cell to change its priority.
    const dropTaskOnQuadrant = (e: React.DragEvent, priority: Priority) => {
      e.preventDefault();
      const taskId = draggedTaskRef.current;
      if (!taskId) {return;}
      draggedTaskRef.current = null;
      vscode.postMessage({ command: "setTaskPriority", taskId, priority });
    };

    return (
      <div style={{ ...panelsUniformBackgroundShape, alignItems: "stretch", display: "flex", gap: "16px", height: "100%", minHeight: 0, overflowX: "auto" }}>
        <div style={{ flex: "7 1 0px", minWidth: "320px", display: "flex", flexDirection: "column", gap: "10px" }}>
          <div className="lynvo-actions">
            <div className="lynvo-filters">
              <FilterSearch value={searchTerm} onChange={setSearchTerm} />
              <FilterLabels value={activeFilterLabel} onChange={setActiveFilterLabel} labels={Object.values(boardData.labels ?? {})} />
              <FilterStatuses value={statusFilter} onChange={setStatusFilter} columns={sortedColumns} />
              <FilterReset onReset={resetFilters} disabled={!isFiltering} />
            </div>
          </div>
          <div style={{ flex: 1, minHeight: "120px", display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gridAutoRows: "1fr", gap: "10px" }}>
            {PRIORITY_NAMES_ORDERED.map((name) => {
              const priority = name as Priority;
              const count = countByPriority.get(priority) || 0;
              const isSelected = selectedPriority === priority;
              return (
                <button
                  key={priority}
                  type="button"
                  onClick={() => setSelectedPriority(priority)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => dropTaskOnQuadrant(e, priority)}
                  style={{
                    position: "relative",
                    border: cellBorder(isSelected),
                    borderRadius: "6px",
                    padding: "4px",
                    minHeight: "40px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: "8px",
                    cursor: "pointer",
                  }}
                >
                  <span style={{ color: priorityColors[priority], fontSize: "14px", fontWeight: 700 }}>{t(priority)}</span>
                  {count > 0 && countBadge(count)}
                </button>
              );
            })}
          </div>
          <div style={{ color: "var(--vscode-descriptionForeground)", fontSize: "12px" }}>
            {t("You can drag-and-drop a task between cells and the Tasks View column.")}
          </div>
        </div>

        <div
          style={{
            flex: "3 1 0px",
            minWidth: "240px",
            display: "flex",
            flexDirection: "column",
            border: "1px solid var(--lynvo-border, var(--vscode-panel-border, #3a3a3a))",
            borderRadius: "8px",
            minHeight: 0,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              padding: "10px",
              borderBottom: "1px solid var(--lynvo-border, var(--vscode-panel-border, #3a3a3a))",
            }}
          >
            <h3 style={{ margin: 0, fontSize: "14px", flex: 1, minWidth: "0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              <span style={{ color: priorityColors[selectedPriority] }}>{t(selectedPriority)}</span>
            </h3>
            <div style={{ display: "flex", gap: "5px", alignItems: "center", flexShrink: 0 }}>
              {/* When opening the Add Task Form :
                * We use the sentinel "column" to mark that the form is not attached to a board column.
                * And we prefill the priority with the currently selected quadrant - main feature of the Eisenhower panel.
                */}
              <button type="button" className="icon-btn" onClick={() => openAddTaskForm(EISENHOWER_CREATE_SENTINEL, undefined, selectedPriority)} title={t("Add task")} aria-label={t("Add task")} style={iconButtonStyle}><PlusIcon /></button>
              <button type="button" className="icon-btn" onClick={() => vscode.postMessage({ command: "clearPriorityTasks", priority: selectedPriority })} title={t("Remove all tasks")} aria-label={t("Remove all tasks")} style={iconButtonStyle}><BroomIcon /></button>
              <button type="button" className="icon-btn" onClick={cycleTaskView} title={t("Switch task view (currently {0})", taskView === "collapsed" ? t("Collapsed view") : taskView === "full" ? t("Full view") : t("Normal view"))} aria-label={t("Switch task view")} style={iconButtonStyle}><EyeIcon /></button>
            </div>
          </div>
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "10px" }}>
            {editingTask ? (
              renderTaskCard(editingTask)
            ) : creatingInEisenhower ? (
              renderAddTaskForm()
            ) : tasksOfThePriority.length === 0 ? (
              <div style={{ opacity: 0.6, padding: "10px" }}>
                { t("No tasks for this priority under the specified filters.") }
                <div>{t("You can add a task with the Plus button.")}</div>
              </div>
            ) : (
              tasksOfThePriority.map(renderTaskCard)
            )}
          </div>
        </div>
      </div>
    );
  };

  const renderIdentitiesManager = () => {
    if (!boardData) {return null;}

    const unfilteredIdentities = Object.values(boardData.identities || {});

    // Search: plain text matches (with startsWith) the display name or id.
    // `#skill:Label` tokens filter by skill, e.g. `#skill:UI`, `#skill:R&D #skill:UI`.
    // When a typed `#skill:` token resolves to a known skill, it is committed into
    // `skillFilterIds` (shown as bubbles on the filters bar below the search bar)
    // and keeps applying even if the search input is cleared.
    // Multiple skill filters combine with & (all), | (any) or ! (none) —
    // toggled beside the sort option; default is &. Unknown skill tokens are ignored.
    const labelNameById = new Map<string, string>();
    const labelIdByName = new Map<string, string>();
    Object.values(boardData.labels || {}).forEach((label) => {
      labelNameById.set(label.id, label.name);
      labelIdByName.set(label.name.toLowerCase(), label.id);
    });
    const resolveSkillToken = (token: string): string | undefined => {
      const lower = token.trim().toLowerCase();
      if (lower === "all-trade") {return ALL_TRADE_SKILL;}
      return labelIdByName.get(lower);
    };
    // A `#skill:` token is committed into the filter bubbles when it is
    // terminated by the space bar (or Enter): committing on every keystroke
    // would shadow longer skill names that share a prefix (e.g. `Ex` vs `Example`).
    const commitLastToken = (text: string) => {
      const tokens = text.split(/\s+/).filter((token) => token.length > 0);
      const last = tokens[tokens.length - 1];
      if (!last || !/^#skill:/i.test(last)) {return;}
      const skillId = resolveSkillToken(last.slice("#skill:".length));
      if (!skillId) {return;}
      setSkillFilterIds((prev) => (prev.includes(skillId) ? prev : [...prev, skillId]));
      // The committed token now lives as a bubble; drop it from the search input.
      setIdentitySearch(tokens.slice(0, -1).join(" "));
    };
    const searchTokens = identitySearch.split(/\s+/).filter((token) => token.length > 0);
    // Any token starting with `#` is a (possibly still-incomplete) metatag like
    // `#skill:Label`: it must not pollute the name search while it is being typed.
    const nameTerm = searchTokens
      .filter((token) => !token.startsWith("#"))
      .join(" ")
      .toLowerCase();
    const filteredIdentities = unfilteredIdentities.filter((identity) => {
      if (nameTerm && !(
        identity.displayName.toLowerCase().startsWith(nameTerm)
        || identity.id.toLowerCase().startsWith(nameTerm)
      )) {
        return false;
      }
      if (skillFilterIds.length === 0) {return true;}
      const skills = identity.skills || [];
      switch (skillFilterMode) {
        case "and":
          return skillFilterIds.every((skillId) => skills.includes(skillId));
        case "not":
          return skillFilterIds.every((skillId) => !skills.includes(skillId));
        default: //or
          skillFilterIds.some((skillId) => skills.includes(skillId));
      }
    });

    // Rank for the "recently active" sort: the current active identity is rank 0,
    // then the ones most recently made current this session (recency history);
    // identities never activated this session rank last.
    const recentRank = (id: string): number => {
      if (id === activeIdentityId) {return 0;}
      const idx = recentIdentityIds.indexOf(id);
      return idx === -1 ? Number.MAX_SAFE_INTEGER : idx + 1;
    };
    // Human-readable list of an identity's selected skills (Skills button tooltip).
    const describeSkills = (identity: LynvoIdentity): string =>
      (identity.skills || [])
        .map((skillId) => (skillId === ALL_TRADE_SKILL ? t("All-Trade") : labelNameById.get(skillId) || skillId))
        .join(", ");
    const identities =
      filteredIdentities
      .sort((a, b) => {
        let cmp;
        switch (identitySortKey) {
          case "added":
            cmp = a.createdAt - b.createdAt;
            break;
          case "recent":
            cmp = recentRank(a.id) - recentRank(b.id);
            break;
          case "domain":
            cmp = a.sourceId.localeCompare(b.sourceId, undefined, { sensitivity: "base" });
            break;
          default:
          cmp = a.displayName.localeCompare(b.displayName, undefined, { sensitivity: "base" });
        }
        if (cmp === 0) {
          cmp = a.displayName.localeCompare(b.displayName, undefined, { sensitivity: "base" });
        }
        return identitySortAsc ? cmp : -cmp;
    });
    // Domains are the "source" an identity belongs to.
    // "local" always exists, even on boards that predate the domains registry.
    const domainList = Object.values(boardData.domains || {})
      .sort((a, b) => a.name.localeCompare(b.name));
    const domainOptions = domainList.some((d) => d.name === "local")
      ? domainList
      : [{ name: "local", createdAt: 0 }, ...domainList];

    const assignedCountOf = (identityId: string) =>
      Object.values(boardData.tasks || {})
        .filter((task) => task.assigneeId === identityId).length;

    // Select (or clear) the active identity; recording recency feeds the "recently active" sort.
    const handleActivateIdentity = (identity: LynvoIdentity) => {
      if (identity.id === activeIdentityId) {
        // Toggling off: clear the active identity.
        setActiveIdentityId(undefined);
        vscode.postMessage({ command: "setCurrentIdentity" });
        return;
      }
      // Activating a new identity: carry the previously-active one into the recency
      // history so that switching A -> B pushes A down instead of dropping it
      // (important at startup, where only the persisted active identity is known).
      const previousActive = activeIdentityId;
      setActiveIdentityId(identity.id);
      setRecentIdentityIds((prev) => {
        const rest = prev.filter((id) => id !== identity.id);
        if (previousActive && previousActive !== identity.id && !rest.includes(previousActive)) {
          return [previousActive, ...rest];
        }
        return rest;
      });
      // Update optimistically so that the change shows immediately;
      // the loadData round-trip then confirms and persists it.
      vscode.postMessage({ command: "setCurrentIdentity", identityId: identity.id });
    };

    const submitAddIdentity = () => {
      if (!newIdentityName.trim()) {
        setIdentityError(t("Display name cannot be empty."));
        return;
      }
      if (!newIdentityDomain.trim()) {
        setIdentityError(t("A domain must be selected for the identity."));
        return;
      }
      setIdentityError("");
      vscode.postMessage({
        command: "addIdentity",
        displayName: newIdentityName.trim(),
        sourceId: newIdentityDomain,
        setActive: newIdentitySetActive,
      });
      setNewIdentityName("");
    };

    const submitEditIdentity = (id: string) => {
      setIdentityError("");
      vscode.postMessage({
        command: "editIdentityName",
        identityId: id,
        displayName: editIdentityName
      });
      setEditingIdentityId(null);
    };

    const submitAddLocalDomain = () => {
      if (!domainName.trim()) {return;}
      setIdentityError("");
      vscode.postMessage({ command: "addLocalDomain", name: domainName.trim() });
      setDomainName("");
    };

    const submitAddRemoteDomain = () => {
      setIdentityError("");
      vscode.postMessage({ command: "addRemoteDomain", provider: domainProvider });
    };

    // Switch the panel between the Identities list and the Domains form.
    const showIdentities = () => {
      setIdentityError("");
      // Reset the domain form when leaving it.
      setDomainName("");
      setDomainInputType("text");
      setShowAddDomain(false);
    };
    const showDomains = () => {
      setIdentityError("");
      setDomainInputType("text");
      setShowAddDomain(true);
    };

    // Shared per-column layout so that the header and each row stay aligned.
    const colName: React.CSSProperties = { flex: "2 1 150px", minWidth: "150px" };
    const colId: React.CSSProperties = { flex: "2 1 160px", minWidth: "160px" };
    const colSource: React.CSSProperties = { flex: "0 0 84px" };
    const colDomain: React.CSSProperties = { flex: "2 1 130px", minWidth: "130px" };
    const colUsage: React.CSSProperties = { flex: "0 0 56px" };
    const colSkills: React.CSSProperties = { flex: "0 0 84px", textAlign: "center" };
    const colActive: React.CSSProperties = { flex: "0 0 52px" };
    const colActions: React.CSSProperties = { flex: "0 0 92px" };
    const row: React.CSSProperties = {
      display: "flex",
      alignItems: "center",
      gap: "10px",
      padding: "9px 12px",
    };

    const typeButton = (kind: "text" | "thirdparty"): React.CSSProperties => ({
      padding: "4px 10px",
      borderRadius: "6px",
      border: "1px solid var(--vscode-widget-border)",
      backgroundColor: domainInputType === kind ? "var(--vscode-button-background)" : "transparent",
      color: domainInputType === kind ? "var(--vscode-button-foreground)" : "inherit",
      cursor: "pointer",
    });

    // Segmented "view" buttons in the header (Identities | Domains).
    const segmentButtonStyle = (active: boolean): React.CSSProperties => ({
      ...iconButtonStyle,
      border: `1px solid ${active ? "var(--vscode-button-border, var(--vscode-widget-border))" : "var(--vscode-widget-border)"}`,
      backgroundColor: active ? "var(--vscode-button-background)" : "transparent",
      color: active ? "var(--vscode-button-foreground)" : "inherit",
      cursor: "pointer",
    });

    // Skills editor popup, shown as a full-width row,
    // under the identity whose skills are being edited.
    // Lists the existing labels as toggle bubbles, plus
    // the baked-in All-Trade skill, then Save / Cancel.
    const renderSkillsEditor = (identity: LynvoIdentity) => {
      const allLabels = boardData?.labels ? Object.values(boardData.labels) : [];
      const allTradeSelected = draftSkills.includes(ALL_TRADE_SKILL);
      // All-Trade is mutually exclusive with the individual label skills:
      // selecting it unsets them (a worker is either a generalist, or lists
      // specific skills). While All-Trade is on, the label bubbles are disabled
      // (greyed out), so turn it off (or Clear) to pick specific skills.
      const toggleSkill = (skillId: string) => {
        if (skillId === ALL_TRADE_SKILL) {
          // On: it supersedes specific skills. Off: just drop the token.
          setDraftSkills(allTradeSelected
            ? draftSkills.filter((id) => id !== ALL_TRADE_SKILL)
            : [ALL_TRADE_SKILL]);
          return;
        }
        if (allTradeSelected) {
          return; // Label bubbles are disabled while All-Trade is selected.
        }
        setDraftSkills((current) =>
          current.includes(skillId)
            ? current.filter((id) => id !== skillId)
            : [...current, skillId],
        );
      };
      const clearSkills = () => setDraftSkills([]);
      const saveSkills = () => {
        vscode.postMessage({
          command: "setIdentitySkills",
          identityId: identity.id,
          skills: draftSkills,
        });
        setSkillsEditorIdentityId(null);
      };
      const cancelSkills = () => setSkillsEditorIdentityId(null);

      return (
        <div style={{ padding: "12px 14px", borderBottom: "1px solid var(--vscode-widget-border)", backgroundColor: "var(--vscode-editor-inactiveSelectionBackground)" }}>
          <div style={{ fontSize: "12px", marginBottom: "8px", color: "var(--vscode-descriptionForeground)" }}>
            {t("Select the skills for {0}", identity.displayName)}
          </div>
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center", marginBottom: "12px" }}>
            {allLabels.map((label) => {
              const isSelected = draftSkills.includes(label.id);
              const dimmed = allTradeSelected;
              return (
                <span
                  key={label.id}
                  onClick={dimmed ? undefined : () => toggleSkill(label.id)}
                  aria-disabled={dimmed}
                  style={{
                    padding: "2px 8px",
                    borderRadius: "10px",
                    fontSize: "11px",
                    cursor: dimmed ? "default" : "pointer",
                    opacity: dimmed ? 0.45 : 1,
                    backgroundColor: isSelected && !dimmed ? label.color : "transparent",
                    color: isSelected && !dimmed
                      ? getReadableTextColor(label.color)
                      : dimmed
                        ? "var(--vscode-disabledForeground, var(--vscode-descriptionForeground))"
                        : label.color,
                    border: `1px solid ${dimmed ? "var(--vscode-disabledForeground, var(--vscode-widget-border))" : label.color}`,
                  }}
                >
                  {label.name}
                </span>
              );
            })}
            {/* Baked-in All-Trade skill (not a label): a do-it-all worker. */}
            <span
              onClick={() => toggleSkill(ALL_TRADE_SKILL)}
              style={{
                padding: "2px 8px",
                borderRadius: "10px",
                fontSize: "11px",
                cursor: "pointer",
                backgroundColor: allTradeSelected ? "var(--vscode-charts-yellow, #d4a017)" : "transparent",
                color: allTradeSelected ? "#0d1117" : "var(--vscode-foreground)",
                border: `1px dashed var(--vscode-charts-yellow, #d4a017)`,
              }}
              title={t("All-Trade (can work on all type of tasks)")}
            >
              {t("All-Trade")}
            </span>
          </div>
          <div style={{ display: "flex", gap: "8px" }}>
            <button onClick={clearSkills} style={{ padding: "4px 12px" }}>{t("Clear")}</button>
            <button onClick={saveSkills} style={{ padding: "4px 12px" }}>{t("Save")}</button>
            <button onClick={cancelSkills} style={{ padding: "4px 12px" }}>{t("Cancel")}</button>
          </div>
        </div>
      );
    };

    return (
      <div style={{ ...panelsUniformBackgroundShape, display: "flex", flex: "1 1 0px", flexDirection: "column", minHeight: "0", padding: "20px" }}>
        <div style={{ alignItems: "center", display: "flex", justifyContent: "space-between", marginBottom: "14px", flexWrap: "wrap", gap: "8px" }}>
          <div>
            <h2 style={{ margin: 0 }}>{t("Identities")}</h2>
            <div style={{ fontSize: "11px", color: "var(--vscode-descriptionForeground)" }}>
              {t("Identities are the people or agents that can be assigned to tasks and that sign your changes.")}
              {!activeIdentityId && ` ${t("No currently active identity — your edits are signed as anonymous.")}`}
            </div>
          </div>
          <div style={{ display: "flex", gap: "6px" }}>
            <button
              type="button"
              title={t("Identities")}
              aria-label={t("Identities")}
              aria-pressed={!showAddDomain}
              onClick={showIdentities}
              style={segmentButtonStyle(!showAddDomain)}
            >
              <ProfileHeadIcon />
            </button>
            <button
              type="button"
              title={t("Manage domains")}
              aria-label={t("Manage domains")}
              aria-pressed={showAddDomain}
              onClick={showDomains}
              style={segmentButtonStyle(showAddDomain)}
            >
              <DomainIcon />
            </button>
          </div>
        </div>

        <div style={{ fontSize: "10px", color: "var(--vscode-descriptionForeground)", marginBottom: "12px" }}>
          {t("Search tip: type #skill:Label to filter by skill (e.g. #skill:UI, or #skill:UI #skill:R&D for several).")}
        </div>

        {!showAddDomain && (
        <div style={{ display: "flex", gap: "8px", alignItems: "center", marginBottom: "12px", flexWrap: "wrap" }}>
          <div style={{ position: "relative", flex: 1, minWidth: "160px" }}>
            <input
              value={identitySearch}
              onChange={(e) => setIdentitySearch(e.target.value)}
              onKeyUp={(e) => {
                if (e.key === " " || e.key === "Enter") {
                  commitLastToken(e.currentTarget.value);
                }
              }}
              placeholder={t("Search identities...")}
              style={{ width: "100%", padding: "5px", paddingRight: identitySearch.length > 0 ? "26px" : "5px" }}
              aria-label={t("Search identities")}
            />
            {identitySearch.length > 0 && (
              <button
                type="button"
                onClick={() => setIdentitySearch("")}
                title={t("Clear search")}
                aria-label={t("Clear search")}
                style={{
                  position: "absolute",
                  right: "4px",
                  top: "50%",
                  transform: "translateY(-50%)",
                  border: "none",
                  background: "transparent",
                  padding: "2px 4px",
                  margin: 0,
                  cursor: "pointer",
                  color: "var(--vscode-descriptionForeground)",
                  fontSize: "14px",
                  lineHeight: 1,
                  display: "inline-flex",
                  alignItems: "center",
                }}
              >
                <span aria-hidden="true">×</span>
              </button>
            )}
          </div>
          <select
            value={identitySortKey}
            onChange={(e) => setIdentitySortKey(e.target.value as "name" | "added" | "recent" | "domain")}
            style={{ padding: "4px" }}
            aria-label={t("Sort identities by")}
          >
            <option value="name">{t("Name")}</option>
            <option value="added">{t("Added date")}</option>
            <option value="recent">{t("Recently active")}</option>
            <option value="domain">{t("Domain")}</option>
          </select>
          <button
            type="button"
            className="icon-btn"
            style={iconButtonStyle}
            onClick={() => setIdentitySortAsc((value) => !value)}
            title={
              identitySortKey === "added"
                ? identitySortAsc
                  ? t("Oldest first")
                  : t("Newest first")
                : identitySortKey === "recent"
                  ? identitySortAsc
                    ? t("Most recently active first")
                    : t("Least recently active first")
                  : identitySortAsc
                    ? t("Sort: A to Z")
                    : t("Sort: Z to A")
            }
            aria-label={t("Toggle identity sort order")}
          >
            <SortIcon direction={identitySortAsc ? "asc" : "desc"} />
          </button>
        </div>
        )}

        {/* Skill filters bar: appears only when at least one valid `#skill:` token has been entered. */}
        {!showAddDomain && skillFilterIds.length > 0 && (
          <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap", marginBottom: "12px" }}>
            <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
            {skillFilterIds.map((skillId) => {
              const isAllTrade = skillId === ALL_TRADE_SKILL;
              const label = isAllTrade ? undefined : boardData.labels ? boardData.labels[skillId] : undefined;
              const bubbleColor = isAllTrade
                ? "var(--vscode-charts-yellow, #d4a017)"
                : label?.color || "var(--vscode-editor-inactiveSelectionBackground)";
              const bubbleName = isAllTrade ? t("All-Trade") : label?.name || skillId;
              return (
                <span
                  key={skillId}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "5px",
                    padding: "2px 8px",
                    borderRadius: "12px",
                    fontSize: "11px",
                    border: `1px solid ${bubbleColor}`,
                    backgroundColor: bubbleColor,
                    color: isAllTrade ? "#0d1117" : label ? getReadableTextColor(label.color) : "inherit",
                  }}
                >
                  {bubbleName}
                  <button
                    type="button"
                    title={t("Remove skill filter")}
                    aria-label={`${t("Remove skill filter")}: ${bubbleName}`}
                    onClick={() => setSkillFilterIds((prev) => prev.filter((id) => id !== skillId))}
                    style={{
                      border: "none",
                      background: "transparent",
                      padding: 0,
                      margin: 0,
                      cursor: "pointer",
                      fontSize: "13px",
                      lineHeight: 1,
                      color: "inherit",
                      display: "inline-flex",
                      alignItems: "center",
                    }}
                  >
                    <span aria-hidden="true">×</span>
                  </button>
                </span>
              );
            })}
            <button
              type="button"
              onClick={() => setSkillFilterIds([])}
              title={t("Clear all skill filters")}
              aria-label={t("Clear all skill filters")}
              style={{
                padding: "2px 8px",
                borderRadius: "10px",
                fontSize: "11px",
                border: "none",
                background: "transparent",
                cursor: "pointer",
                color: "var(--vscode-descriptionForeground)",
              }}
            >
              {t("Clear")}
            </button>
            </div>
            {/* Skill-filter mode: & = all, | = any, ! = none. */}
            <div style={{ marginLeft: "auto", display: "inline-flex", borderRadius: "6px", border: "1px solid var(--vscode-widget-border)" }}>
              {(["and", "or", "not"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setSkillFilterMode(mode)}
                  title={
                    mode === "and"
                      ? t("Match all selected skills ( & )")
                      : mode === "or"
                        ? t("Match any selected skill ( | )")
                        : t("Match none of the selected skills ( ! )")
                  }
                  aria-label={
                    mode === "and"
                      ? t("Match all selected skills ( & )")
                      : mode === "or"
                        ? t("Match any selected skill ( | )")
                        : t("Match none of the selected skills ( ! )")
                  }
                  aria-pressed={skillFilterMode === mode}
                  style={{
                    padding: "3px 9px",
                    fontSize: "12px",
                    fontWeight: 700,
                    lineHeight: 1.4,
                    border: "none",
                    cursor: "pointer",
                    backgroundColor: skillFilterMode === mode ? "var(--vscode-button-background)" : "transparent",
                    color: skillFilterMode === mode ? "var(--vscode-button-foreground)" : "inherit",
                  }}
                >
                  {mode === "and" ? "&" : mode === "or" ? "|" : "!"}
                </button>
              ))}
            </div>
          </div>
        )}

        {showAddDomain && (
          <div style={{ backgroundColor: "var(--vscode-editor-inactiveSelectionBackground)", padding: "12px", borderRadius: "8px", marginBottom: "16px" }}>
            {/* Existing domains as bubbles. Each one carries a `x` to remove it - except the protected "local" */}
            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "12px" }}>
              {domainOptions.map((domain) => (
                <span
                  key={domain.name}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "5px",
                    padding: "2px 8px",
                    borderRadius: "12px",
                    fontSize: "11px",
                    border: "1px solid var(--vscode-widget-border)",
                    backgroundColor: "var(--vscode-editor-background)",
                  }}
                >
                  {domain.name}
                  {domain.name !== "local" && (
                    <button
                      type="button"
                      title={t("Remove domain")}
                      aria-label={`${t("Remove domain")}: ${domain.name}`}
                      onClick={() => {
                        setIdentityError("");
                        vscode.postMessage({ command: "removeDomain", name: domain.name });
                      }}
                      style={{
                        border: "none",
                        background: "transparent",
                        padding: 0,
                        margin: 0,
                        cursor: "pointer",
                        color: "var(--vscode-errorForeground)",
                        fontSize: "13px",
                        lineHeight: 1,
                        display: "inline-flex",
                        alignItems: "center",
                      }}
                    >
                      <span aria-hidden="true">×</span>
                    </button>
                  )}
                </span>
              ))}
            </div>
            <div style={{ display: "flex", gap: "6px", marginBottom: "10px", flexWrap: "wrap" }}>
              <button type="button" onClick={() => setDomainInputType("text")} style={typeButton("text")}>{t("Text")}</button>
              <button type="button" onClick={() => setDomainInputType("thirdparty")} style={typeButton("thirdparty")}>{t("Third-party auth")}</button>
            </div>
            {domainInputType === "text" ? (
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
                <input
                  autoFocus
                  placeholder={t("New domain name...")}
                  value={domainName}
                  onChange={(e) => { setDomainName(e.target.value); setIdentityError(""); }}
                  onKeyDown={(e) => { if (e.key === "Enter") {submitAddLocalDomain();} }}
                  style={{ flex: 1, minWidth: "160px", padding: "5px" }}
                  aria-label={t("Domain name")}
                />
                <button type="button" className="icon-btn" style={iconButtonStyle} onClick={submitAddLocalDomain} disabled={!domainName.trim()} title={t("Add domain")} aria-label={t("Add domain")}><PlusIcon /></button>
              </div>
            ) : (
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
                <select
                  value={domainProvider}
                  onChange={(e) => setDomainProvider(e.target.value)}
                  style={{ flex: 1, minWidth: "160px", padding: "5px" }}
                  aria-label={t("Provider")}
                >
                  <option value="github">GitHub</option>
                  <option value="gitlab">GitLab</option>
                </select>
                <button type="button" className="icon-btn" style={iconButtonStyle} onClick={submitAddRemoteDomain} title={t("Sign in with GitHub")} aria-label={t("Sign in with GitHub")}><ExternalArrowIcon /></button>
              </div>
            )}
          </div>
        )}

        {identityError && (
          <div style={{ backgroundColor: "var(--vscode-inputValidation-errorBackground, #5a1d1d)", color: "var(--vscode-inputValidation-errorForeground, #f77)", padding: "8px 10px", borderRadius: "6px", marginBottom: "12px", fontSize: "12px" }}>
            {identityError}
          </div>
        )}

        {!showAddDomain && (
        <div
          style={{
            flex: "1 1 auto",
            minHeight: "0",
            overflowY: "auto",
            overflowX: "auto",
            border: "1px solid var(--vscode-widget-border)",
            borderRadius: "6px",
          }}
        >
          {/* Keeps the table at its natural width on narrow windows:
              the container above then scrolls horizontally instead of the rows overflowing invisibly. */}
          <div style={{ minWidth: "888px" }}>
          {/* Header row */}
          <div style={{ ...row, position: "sticky", top: 0, zIndex: 1, backgroundColor: "var(--vscode-editor-background)", fontWeight: 700, fontSize: "11px", color: "var(--vscode-descriptionForeground)", borderBottom: "1px solid var(--vscode-widget-border)" }}>
            <div style={colName}>{t("Name")}</div>
            <div style={colId}>{t("ID")}</div>
            <div style={colSource}>{t("Source")}</div>
            <div style={colDomain}>{t("Domain")}</div>
            <div style={{ ...colUsage, textAlign: "right" }}>{t("Usage")}</div>
            <div style={colSkills}>{t("Skills")}</div>
            <div style={{ ...colActive, textAlign: "center" }}>{t("Active")}</div>
            <div style={colActions} />
          </div>

          {identities.map((identity) => {
            const isCurrent = identity.id === activeIdentityId;
            const isEditing = editingIdentityId === identity.id;
            const isSkillsOpen = skillsEditorIdentityId === identity.id;
            const skillCount = identity.skills?.length || 0;
            // The name is truncated so that it does not overflow towards the next column;
            // the full name stays on hover, and the Clipboard button copies it in full.
            const nameDisplay = truncateText(identity.displayName, 16);
            return (
              <React.Fragment key={identity.id}>
              <div
                style={{ ...row, borderBottom: isSkillsOpen ? "none" : "1px solid var(--vscode-widget-border)", backgroundColor: isCurrent ? "var(--vscode-list-activeSelectionBackground, transparent)" : "transparent" }}
              >
                {/* Name :
                    Only the display name is editable (sourceId is locked, especially for remote domains).
                    The Save/Cancel button live in the Actions cell (below) to avoid cursor travel. */}
                <div style={colName}>
                  {isEditing ? (
                    <input
                      autoFocus
                      value={editIdentityName}
                      onChange={(e) => { setEditIdentityName(e.target.value); setIdentityError(""); }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {submitEditIdentity(identity.id);}
                        if (e.key === "Escape") {setEditingIdentityId(null);}
                      }}
                      style={{ width: "100%", minWidth: 0, padding: "3px" }}
                      aria-label={t("Display name")}
                    />
                  ) : (
                    <span style={{ fontWeight: 700, fontSize: "13px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={identity.displayName}>{nameDisplay}</span>
                  )}
                </div>

                {/* ID */}
                <div style={{ ...colId, fontSize: "11px", color: "var(--vscode-descriptionForeground)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {identity.id}
                </div>

                {/* Source: provider (local / github / gitlab). */}
                <div style={{ ...colSource, fontSize: "12px" }}>{identity.source}</div>

                {/* Domain: the identity's domain (sourceId). */}
                <div style={{ ...colDomain, fontSize: "12px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{identity.sourceId}</div>

                {/* Usage: number of tasks assigned to this identity. */}
                <div style={{ ...colUsage, textAlign: "right", fontSize: "12px" }}>{assignedCountOf(identity.id)}</div>

                {/* Skills: labels the identity can work on, plus the All-Trade token. */}
                <div style={{ ...colSkills, textAlign: "center" }}>
                  <button
                    type="button"
                    onClick={() => {
                      setSkillsEditorIdentityId(identity.id);
                      setDraftSkills(identity.skills || []);
                      setIdentityError("");
                    }}
                    style={{
                      padding: "2px 8px",
                      borderRadius: "10px",
                      fontSize: "11px",
                      whiteSpace: "nowrap",
                      cursor: "pointer",
                      border: "1px solid var(--vscode-widget-border)",
                      backgroundColor: skillCount > 0 ? "var(--vscode-editor-inactiveSelectionBackground)" : "transparent",
                      color: "inherit",
                    }}
                    title={skillCount > 0 ? `${t("Select skills")}\n\n${t("{0} Set", describeSkills(identity))}` : t("Select skills")}
                    aria-label={`${t("Skills")}: ${identity.displayName}`}
                  >
                    {skillCount > 0 ? t("{0} Set", skillCount) : t("Add")}
                  </button>
                </div>

                {/* Active: a single radio to pick the identity that signs changes.
                    Clicking the already-selected radio clears the active identity. */}
                <div style={{ ...colActive, textAlign: "center" }}>
                  <input
                    type="radio"
                    name="activeIdentity"
                    value={identity.id}
                    checked={isCurrent}
                    onClick={() => handleActivateIdentity(identity)}
                    title={isCurrent ? t("Clear current") : t("Set as current")}
                    aria-label={`${isCurrent ? t("Clear current") : t("Set as current")}: ${identity.displayName}`}
                  />
                </div>

                {/* Actions:
                    The primary are Edit/Delete;
                    When editing, Save/Cancel replace the primaries. */}
                <div style={{ ...colActions, display: "flex", justifyContent: "flex-end", gap: "2px" }}>
                  {isEditing ? (
                    <>
                      <button className="icon-btn" style={iconButtonStyle} onClick={() => submitEditIdentity(identity.id)} title={t("Save")} aria-label={t("Save")}><SaveIcon /></button>
                      <button className="icon-btn" style={iconButtonStyle} onClick={() => setEditingIdentityId(null)} title={t("Cancel")} aria-label={t("Cancel")}><span aria-hidden="true">×</span></button>
                    </>
                  ) : (
                    <>
                      <button type="button" className="icon-btn" style={iconButtonStyle} title={t("Copy Identity ID")} aria-label={t("Copy Identity ID")} onClick={() => vscode.postMessage({ command: "copyIdentity", identityId: identity.id, displayName: identity.displayName, sourceId: identity.sourceId })}><ClipboardIcon /></button>
                      <button type="button" className="icon-btn" style={iconButtonStyle} title={t("Edit name")} aria-label={t("Edit name")} onClick={() => { setEditingIdentityId(identity.id); setEditIdentityName(identity.displayName); setIdentityError(""); }}><EditIcon /></button>
                      <button type="button" className="icon-btn delete" style={{ ...iconButtonStyle, color: "var(--vscode-errorForeground)" }} title={t("Remove")} aria-label={t("Remove")} onClick={() => vscode.postMessage({ command: "removeIdentity", identityId: identity.id })}><DeleteIcon /></button>
                    </>
                  )}
                </div>
              </div>
              {isSkillsOpen && renderSkillsEditor(identity)}
              </React.Fragment>
            );
          })}

          {identities.length === 0 && (
            <div style={{ padding: "20px", textAlign: "center", color: "var(--vscode-descriptionForeground)", fontSize: "13px" }}>
              {Object.keys(boardData.identities || {}).length > 0
                ? t("No matching identities.")
                : t("No identities yet. Add one below.")}
            </div>
          )}

          {/* Creation row - pinned to the bottom of the table (sticky), as to be always accessible. */}
          <div style={{ ...row, position: "sticky", bottom: 0, zIndex: 1, backgroundColor: "var(--vscode-editor-background)", borderTop: identities.length > 0 ? "1px solid var(--vscode-widget-border)" : "none" }}>
            <div style={colName}>
              <input
                placeholder={t("Display name (shown on the board)")}
                value={newIdentityName}
                onChange={(e) => { setNewIdentityName(e.target.value); setIdentityError(""); }}
                onKeyDown={(e) => { if (e.key === "Enter") {submitAddIdentity();} }}
                style={{ width: "100%", padding: "5px" }}
                aria-label={t("Display name")}
              />
            </div>
            <div style={colId} />
            <div style={colSource} />
            <div style={colDomain}>
              <select
                value={newIdentityDomain}
                onChange={(e) => setNewIdentityDomain(e.target.value)}
                style={{ width: "100%", padding: "5px" }}
                aria-label={t("Domain")}
              >
                {domainOptions.map((domain) => (
                  <option key={domain.name} value={domain.name}>{domain.name}</option>
                ))}
              </select>
            </div>
            <div style={colUsage} />
            <div style={colSkills} />
            <div style={{ ...colActive, textAlign: "center" }}>
              <input
                type="radio"
                title={t("Set as active after creation")}
                aria-label={t("Set as active after creation")}
                aria-pressed={newIdentitySetActive}
                checked={newIdentitySetActive}
                onClick={() => setNewIdentitySetActive((value) => !value)}
              />
            </div>
            <div style={{ ...colActions, display: "flex", justifyContent: "flex-end" }}>
              <button type="button" className="icon-btn" style={iconButtonStyle} onClick={submitAddIdentity} disabled={!newIdentityName.trim()} title={t("Add identity")} aria-label={t("Add identity")}><PlusIcon /></button>
            </div>
          </div>
          </div>
        </div>
        )}
      </div>
    );
  };

  const renderInsights = () => {
    if (!boardData) {return null;}

    const statusStats = tasks.reduce(
      (acc, task) => {
        const colTitle = boardData.columns[task.status]?.title || "Unknown";
        acc[colTitle] = (acc[colTitle] || 0) + 1;
        return acc;
      },
      {} as Record<string, number>,
    );

    const priorityStats = tasks.reduce(
      (acc, task) => {
        const key = task.priority;
        acc[key] += 1;
        return acc;
      },
      { urgent: 0, important: 0, normal: 0, optional: 0 } as Record<Priority, number>,
    );

    // Workforce spread: how labelized tasks compare with labelized identities (skills).
    // Labels are sorted by name so the two tubes stay parallel (same label, same slot).
    const workforceLabels = Object.values(boardData.labels || {}).sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
    );
    const allLabelIds = new Set(workforceLabels.map((label) => label.id));

    // Column focus for the task-side metrics. Empty string ("") means every column.
    // Lets the manager narrow the spread to a column (e.g. exclude archived tasks).
    const scopedLabelUsage: Record<string, number> =
      workforceColumnFilter === ""
        ? labelUsage
        : Object.fromEntries(
            workforceLabels.map((label) => [
              label.id,
              tasks.filter(
                (task) => task.status === workforceColumnFilter && (task.labelIds || []).includes(label.id),
              ).length,
            ]),
          );
    const identities = Object.values(boardData.identities || {});
    const identityCount = identities.length;
    const allTradeIdentityCount = identities.filter((identity) =>
      (identity.skills || []).includes(ALL_TRADE_SKILL),
    ).length;

    // Fractional "skill points" per label (FTE model).
    // An identity is one worker;
    // its capacity is split equally across the skills that it covers.
    // A specialist splits across its listed skills;
    // an All-Trade identity (generalist) splits across every label,
    // so it reports as a fraction on each.
    const skillPoints: Record<string, number> = {};
    identities.forEach((identity) => {
      const skills = (identity.skills || []).filter((skill) => skill !== ALL_TRADE_SKILL);
      if ((identity.skills || []).includes(ALL_TRADE_SKILL)) {
        if (allLabelIds.size > 0) {
          const per = 1 / allLabelIds.size;
          workforceLabels.forEach((label) => {
            skillPoints[label.id] = (skillPoints[label.id] || 0) + per;
          });
        }
      } else if (skills.length > 0) {
        const per = 1 / skills.length;
        skills.forEach((skill) => {
          if (allLabelIds.has(skill)) {
            skillPoints[skill] = (skillPoints[skill] || 0) + per;
          }
        });
      }
    });

    // Demand (tasks) vs supply (skill points), per label, for the ratio row.
    const workforceRatios = workforceLabels
      .map((label) => ({
        label,
        tasks: scopedLabelUsage[label.id] || 0,
        points: skillPoints[label.id] || 0,
      }))
      .filter((ratio) => ratio.tasks > 0 || ratio.points > 0);

    const formatPoints = (value: number): string =>
      Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);

    type WorkforceSegment = { key: string; name: string; value: number; color: string };
    const taskSegments: WorkforceSegment[] = workforceLabels
      .map((label) => ({
        key: label.id,
        name: label.name,
        value: scopedLabelUsage[label.id] || 0,
        color: label.color,
      }))
      .filter((segment) => segment.value > 0);
    // The "by skill" tube shows raw skill claims; All-Trade is its own segment.
    const identitySegments: WorkforceSegment[] = [
      ...workforceLabels
        .map((label) => ({
          key: label.id,
          name: label.name,
          value: identitySkillUsage[label.id] || 0,
          color: label.color,
        }))
        .filter((segment) => segment.value > 0),
      ...(allTradeIdentityCount > 0
        ? [{
            key: ALL_TRADE_SKILL,
            name: t("All-Trade"),
            value: allTradeIdentityCount,
            // A mix of color evocative of Joker cards (to represent the Jacks-of-all-trades)
            // Royal Purple (#4B146E), Crimson (#C9233F), Emerald (#16845B),
            // Golden (#F2D15C), Ivory (#F5F0E6), Midnight (#19151F);
            // Or simple : "var(--vscode-charts-yellow, #d4a017)",
            color: "#4B146E",
          }]
        : []),
    ];

    const renderWorkforceTube = (segments: WorkforceSegment[], emptyText: string) => {
      const total = segments.reduce((sum, segment) => sum + segment.value, 0);
      if (total === 0) {
        return (
          <div style={{ display: "flex", alignItems: "center", height: "26px", padding: "0 8px", borderRadius: "6px", border: "1px solid var(--vscode-widget-border)", color: "var(--vscode-descriptionForeground)", fontSize: "11px" }}>
            {emptyText}
          </div>
        );
      }
      return (
        <div style={{ display: "flex", height: "26px", borderRadius: "6px", overflow: "hidden", border: "1px solid var(--vscode-widget-border)" }}>
          {segments.map((segment) => (
            <div
              key={segment.key}
              style={{
                flex: `${segment.value} 1 0`,
                minWidth: "0",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: segment.color,
                color: segment.key === ALL_TRADE_SKILL ? "#F2D15C" : getReadableTextColor(segment.color),
                fontSize: "11px",
                padding: "0 4px",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                borderRight: "1px solid rgba(0,0,0,0.18)",
              }}
              title={segment.name}
            >
              {segment.name}
            </div>
          ))}
        </div>
      );
    };

    // Ratio row: per label, demand (tasks) : supply (skill points).
    // Segment width follows demand (tasks) so that the work is distributed visibly;
    // labels with no tasks still get a visible slot to read their ratio.
    const renderRatioTube = () => {
      if (workforceRatios.length === 0) {
        return (
          <div style={{ display: "flex", alignItems: "center", height: "26px", padding: "0 8px", borderRadius: "6px", border: "1px solid var(--vscode-widget-border)", color: "var(--vscode-descriptionForeground)", fontSize: "11px" }}>
            {t("No labelized tasks or identities.")}
          </div>
        );
      }
      return (
        <div style={{ display: "flex", height: "26px", borderRadius: "6px", overflow: "hidden", border: "1px solid var(--vscode-widget-border)" }}>
          {workforceRatios.map((ratio) => (
            <div
              key={ratio.label.id}
              style={{
                flex: `${Math.max(ratio.tasks, 1)} 1 0`,
                minWidth: "0",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "4px",
                backgroundColor: ratio.label.color,
                color: getReadableTextColor(ratio.label.color),
                fontSize: "11px",
                padding: "0 4px",
                overflow: "hidden",
                whiteSpace: "nowrap",
                borderRight: "1px solid rgba(0,0,0,0.18)",
              }}
              title={`${ratio.label.name}: ${ratio.tasks} : ${formatPoints(ratio.points)}`}
            >
              <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{ratio.label.name}</span>
              <span style={{ fontWeight: 700 }}>{ratio.tasks} : {formatPoints(ratio.points)}</span>
            </div>
          ))}
        </div>
      );
    };

    return (
      <div style={{ ...panelsUniformBackgroundShape, display: "flex", flex: "1 1 0px", gap: "20px", flexWrap: "wrap", minHeight: "0", overflowY: "auto" }}>
        <div style={{ flex: "1 1 100%", backgroundColor: "var(--vscode-editor-inactiveSelectionBackground)", padding: "20px", borderRadius: "6px" }}>
          <h2 style={{ marginTop: 0 }}>{t("Project Progress")}</h2>
          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "8px" }}>
            <span>
              {t("{0} of {1} tasks completed", metrics.completed, metrics.total)}
            </span>
            <span style={{ fontWeight: "bold" }}>{metrics.completionRate}%</span>
          </div>
          <div style={{ width: "100%", height: "12px", backgroundColor: "var(--vscode-editor-background)", borderRadius: "6px", overflow: "hidden" }}>
            <div
              style={{
                width: `${metrics.completionRate}%`,
                height: "100%",
                backgroundColor: "var(--vscode-button-background)",
              }}
            ></div>
          </div>
        </div>

        <div style={{ flex: "1 1 320px", backgroundColor: "var(--lynvo-panel)", padding: "20px", borderRadius: "6px" }}>
          <h3 style={{ marginTop: 0 }}>{t("Status Breakdown")}</h3>
          <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {Object.entries(statusStats).map(([status, count]) => (
              <li key={status} style={{ padding: "8px 0", borderBottom: "1px solid var(--vscode-widget-border)" }}>
                {status}: <strong>{count}</strong>
              </li>
            ))}
          </ul>
        </div>

        <div style={{ flex: "1 1 100%", backgroundColor: "var(--lynvo-panel)", padding: "20px", borderRadius: "6px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: "8px" }}>
            <h3 style={{ margin: 0 }}>{t("Workforce spread")}</h3>
            <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
              <select
                value={workforceColumnFilter}
                onChange={(e) => setWorkforceColumnFilter(e.target.value)}
                style={{ padding: "4px" }}
                aria-label={t("Filter workforce metrics by column")}
              >
                <option value="">{t("All columns")}</option>
                {sortedColumns.map((column) => (
                  <option key={column.id} value={column.id}>{column.title}</option>
                ))}
              </select>
              <span style={{ fontSize: "12px", fontWeight: 700 }}>{t("{0} workers", identityCount)}</span>
            </div>
          </div>
          <p style={{ margin: "4px 0 14px", fontSize: "12px", color: "var(--vscode-descriptionForeground)" }}>
            {t("How labelized tasks compare with labelized identities (skills).")}
          </p>
          <p style={{ margin: "4px 0 14px", fontSize: "12px", color: "var(--vscode-descriptionForeground)" }}>
            { `*${t("All columns")}`
             + `: ${t("Only labels currently in use are counted. See Completion Columns setting.")}`
            }
          </p>
          <div style={{ marginBottom: "12px" }}>
            <div style={{ fontSize: "12px", marginBottom: "4px", fontWeight: 700 }}>{t("Tasks by label")}</div>
            {renderWorkforceTube(taskSegments, t("No labelized tasks."))}
          </div>
          <div style={{ marginBottom: "12px" }}>
            <div style={{ fontSize: "12px", marginBottom: "4px", fontWeight: 700 }}>{t("Identities by skill")}</div>
            {renderWorkforceTube(identitySegments, t("No labelized identities."))}
          </div>
          <div>
            <div style={{ fontSize: "12px", marginBottom: "4px", fontWeight: 700 }}>{t("Ratio (tasks : skills)")}</div>
            {renderRatioTube()}
          </div>
        </div>

        <div style={{ flex: "1 1 320px", backgroundColor: "var(--lynvo-panel)", padding: "20px", borderRadius: "6px" }}>
          <h3 style={{ marginTop: 0 }}>{t("Risk Metrics")}</h3>
          <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
              <li style={{ padding: "8px 0", borderBottom: "1px solid var(--vscode-widget-border)" }}>
                {t("Overdue tasks")}: <strong>{metrics.overdue}</strong>
              </li>
              <li style={{ padding: "8px 0", borderBottom: "1px solid var(--vscode-widget-border)" }}>
                {t("Stale (>7 days)")}: <strong>{metrics.stale}</strong>
              </li>
              <li style={{ padding: "8px 0" }}>
                {t("In progress")}: <strong>{metrics.inProgress}</strong>
              </li>
          </ul>

          <h4 style={{ marginTop: "16px", marginBottom: "8px" }}>{t("Priority Distribution")}</h4>
          {PRIORITY_NAMES_ORDERED.map((name) => {
            const priority = name as Priority;
            return (
            <div key={priority} style={{ marginBottom: "8px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: "12px" }}>
                <span style={{ color: priorityColors[priority] }}>{t(priority)}</span>
                <span>{priorityStats[priority]}</span>
              </div>
              <div style={{ width: "100%", height: "8px", backgroundColor: "var(--vscode-editor-background)", borderRadius: "5px" }}>
                <div
                  style={{
                    width: `${tasks.length ? Math.round((priorityStats[priority] / tasks.length) * 100) : 0}%`,
                    height: "8px",
                    borderRadius: "5px",
                    backgroundColor: priorityColors[priority],
                  }}
                ></div>
              </div>
            </div>
            );
          })}
        </div>
      </div>
    );
  };

  const renderMapView = () => {
    if (!boardData) {return null;}

    // Apply the shared status filter too, so that the Map's Statuses dropdown
    // behaves like the other panels.
    const mapTasks = filteredTasks
      .filter((task) => statusFilter === "" || task.status === statusFilter)
      .sort(
        (a, b) =>
          sortedColumns.findIndex((column) => column.id === a.status) -
            sortedColumns.findIndex((column) => column.id === b.status) ||
          (a.position ?? a.createdAt) - (b.position ?? b.createdAt),
      );

    // Tidy layout (one swim lane per column) sizes the canvas and provides
    // the default position of every node the user has not dragged yet.
    const tidy = tidyMapLayout(mapTasks, sortedColumns);
    const mapWidth = tidy.width;
    const mapHeight = tidy.height;
    const nodePositions = new Map<string, MapNodePosition>();

    mapTasks.forEach((task) => {
      nodePositions.set(task.id, mapNodePositions[task.id] || tidy.positions[task.id]);
    });

    // "Tidy up" (broom button in the legend bar):
    // re-lay every node out with the tidy, overlap-free layout.
    const tidyMap = () => setMapNodePositions(tidy.positions);

    // Full relation set per task (own stored + derived `blocks` / reverse `related`-`duplicates`)
    // so that the map shows every edge (schema 3.0.0 canonical model).
    // Each stored edge is drawn exactly once: an edge appears in BOTH endpoints' full sets
    // (e.g. a `blocked-by`/`blocks` pair, or a reverse `related`), so dedupe by canonical
    // edge key and use it as the React key - this keeps lines clean when a relation is
    // broken or an endpoint is filtered out (no lingering or duplicated line artefacts).
    const seenEdgeKeys = new Set<string>();
    const relationLines: { edgeKey: string; relation: ReturnType<typeof fullRelationsForTask>[number]; source: LynvoTask; target: LynvoTask }[] = [];
    for (const task of mapTasks) {
      for (const relation of fullRelationsForTask(boardData, task.id)) {
        const target = boardData.tasks[relation.targetTaskId];
        if (!target) {continue;}
        const edgeKey = relationEdgeKey(task.id, relation.type, relation.targetTaskId);
        if (seenEdgeKeys.has(edgeKey)) {continue;}
        seenEdgeKeys.add(edgeKey);
        relationLines.push({ edgeKey, relation, source: task, target });
      }
    }

    const selectedTask = selectedMapTaskId ? boardData.tasks[selectedMapTaskId] : null;
    const selectedRelations = selectedTask ? fullRelationsForTask(boardData, selectedTask.id) : [];
    // The Add Task form temporarily replaces the column (like the Calendar / Eisenhower panels).
    const creatingInMap = addingTaskColId === MAP_CREATE_SENTINEL;
    // The three connection operations the user can pre-select on the Map column header.
    // A plain click selects a node; a Ctrl/Cmd+click connects the already-selected node to it.
    // Alphabetical by relation type (blocked-by, duplicates, related),
    // each shown with its in-code relation symbol (!, =, &).
    const relationModes: { value: LynvoTaskRelationType; label: string; symbol: string }[] = [
      { value: "blocked-by", label: t("Add BlockedBy"), symbol: "!" },
      { value: "duplicates", label: t("Add Duplicate"), symbol: "=" },
      { value: "related", label: t("Add Related"), symbol: "&" },
    ];

    return (
      <div style={{ ...panelsUniformBackgroundShape, alignItems: "stretch", display: "flex", gap: "16px", height: "100%", minHeight: 0, overflowX: "auto" }}>
        <div style={{ flex: "7 1 0px", minWidth: "420px", display: "flex", flexDirection: "column", gap: "10px" }}>
        <div className="lynvo-actions">
          <div className="lynvo-filters">
            <FilterSearch value={searchTerm} onChange={setSearchTerm} />
            <FilterLabels value={activeFilterLabel} onChange={setActiveFilterLabel} labels={Object.values(boardData.labels ?? {})} />
            <FilterPriorities value={activePriorityFilter} onChange={setActivePriorityFilter} />
            <FilterStatuses value={statusFilter} onChange={setStatusFilter} columns={sortedColumns} />
            <FilterReset onReset={resetFilters} disabled={!isFiltering} />
          </div>
        </div>
        <div
          ref={mapViewportRef}
            className={`lynvo-task-map${isMapPanning ? " panning" : ""}`}
            tabIndex={0}
            onWheel={handleMapWheel}
            onPointerDown={handleMapBackgroundPointerDown}
            title={t("Drag the background to move.") +
                  `\n${t("Use {0}+Wheel to zoom, or the +, -, 0 keys.", getModifierKeyLabel())}`}
            style={{ flex: "1 1 0px", minWidth: "420px", minHeight: "0" }}
          >
            {mapTasks.length > 0 ? (
              <div
                className={`lynvo-task-map-zoom-surface${zoomAnimating ? " zoom-anim" : ""}`}
                style={{
                  width: `${mapWidth}px`,
                  height: `${mapHeight}px`,
                  transform: `translate(${mapPanOffset.x}px, ${mapPanOffset.y}px)`,
                }}
              >
                <div
                  ref={mapCanvasRef}
                  className="lynvo-task-map-canvas"
                  style={{
                    width: `${mapWidth}px`,
                    height: `${mapHeight}px`,
                    transform: `scale(${mapZoom})`,
                  }}
                >
                  <svg viewBox={`0 0 ${mapWidth} ${mapHeight}`} preserveAspectRatio="none" aria-hidden="true">
                    {relationLines.map(({ edgeKey, relation, source, target }) => {
                      const from = nodePositions.get(source.id);
                      const to = nodePositions.get(target.id);
                      if (!from || !to) {return null;}

                      const isBlocking = relation.type === "blocks" || relation.type === "blocked-by";
                      return (
                        <line
                          key={edgeKey}
                          x1={from.x}
                          y1={from.y}
                          x2={to.x}
                          y2={to.y}
                          stroke={isBlocking ? "#f85149" : "var(--vscode-textLink-foreground)"}
                          strokeWidth={isBlocking ? 2.4 : 1.7}
                          strokeDasharray={relation.type === "related" ? "6 5" : undefined}
                          opacity={0.72}
                          vectorEffect="non-scaling-stroke"
                        />
                      );
                    })}
                  </svg>
                  {mapTasks.map((task) => {
                    const column = boardData.columns[task.status];
                    const position = nodePositions.get(task.id) || { x: mapWidth / 2, y: mapHeight / 2 };
                    const priority = task.priority;
                    const dueState = getDueState(task);
                    const isSelected = selectedMapTaskId === task.id;
                    // Urgent = thickest outline, Optional = thinnest.
                    const borderWidth = 5 - PRIORITY_NAMES_ORDERED.findIndex((name) => name === priority);
                    // A node already linked to the selected task (any relation, either direction)
                    // cannot receive a new connection: not-allowed cursor + hint on hover.
                    const isLinkedToSelection =
                      selectedMapTaskId !== null &&
                      selectedMapTaskId !== task.id &&
                      hasRelationBetween(boardData, selectedMapTaskId, task.id);

                    return (
                      <button
                        key={task.id}
                        className={`lynvo-map-node ${dueState} ${isSelected ? "selected" : ""}`}
                        onPointerDown={(event) => {
                          const target = event.currentTarget;
                          const canvas = mapCanvasRef.current;
                          if (!canvas) {return;}
                          const canvasRect = canvas.getBoundingClientRect();
                          const pointerX = (event.clientX - canvasRect.left) / mapZoom;
                          const pointerY = (event.clientY - canvasRect.top) / mapZoom;
                          mapDragRef.current = {
                            taskId: task.id,
                            offsetX: pointerX - position.x,
                            offsetY: pointerY - position.y,
                            moved: false,
                          };
                          target.setPointerCapture(event.pointerId);
                        }}
                        onClick={(e) => handleMapTaskClick(task.id, e.ctrlKey || e.metaKey)}
                        title={`${task.title} · ${t(priority)}${isLinkedToSelection ? `\n${t("Already linked to the selected task.")}` : ""}`}
                        style={{
                          left: `${position.x}px`,
                          top: `${position.y}px`,
                          border: `${borderWidth}px solid ${priorityColors[priority]}`,
                          cursor: isLinkedToSelection ? "not-allowed" : undefined,
                        }}
                      >
                        <span className="lynvo-map-node-dot" style={{ background: column?.color || "var(--vscode-button-background)" }} aria-hidden="true" />
                        <span className="lynvo-map-node-body">
                          <span className="lynvo-map-node-title">{task.title}</span>
                          <span className="lynvo-map-node-status">{column?.title || t("No column")}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="lynvo-map-empty">{t("No tasks match the current filters.")}</div>
            )}
          </div>
          <div style={{ display: "flex", gap: "10px", alignItems: "center", flexWrap: "wrap" }}>
            <div className="lynvo-map-controls" aria-label={t("Map zoom controls")}>
              <button onClick={() => updateMapZoom(mapZoom - mapZoomStep)} title={t("Zoom out")}>
                -
              </button>
              <span className="lynvo-map-zoom-value">{Math.round(mapZoom * 100)}%</span>
              <button onClick={() => updateMapZoom(mapZoom + mapZoomStep)} title={t("Zoom in")}>
                +
              </button>
              <button onClick={() => updateMapZoom(1)} title={t("Reset zoom")}>
                1:1
              </button>
              <button onClick={tidyMap} title={t("Tidy up")} aria-label={t("Tidy up")}>
                <BroomIcon />
              </button>
            </div>
            <div style={{ color: "var(--vscode-descriptionForeground)", fontSize: "12px" }}>
              {t("Click a task to select it. {0}+click another to connect it.", getModifierKeyLabel())}
            </div>
          </div>
        </div>
          <div
            style={{
              flex: "3 1 0px",
              minWidth: "280px",
              display: "flex",
              flexDirection: "column",
              alignSelf: "stretch",
              border: "1px solid var(--lynvo-border, var(--vscode-panel-border, #3a3a3a))",
              borderRadius: "8px",
              minHeight: 0,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "8px", padding: "10px", borderBottom: "1px solid var(--lynvo-border, var(--vscode-panel-border, #3a3a3a))", flexWrap: "wrap" }}>
              <div style={{ display: "flex", gap: "5px", alignItems: "center", flexWrap: "wrap" }}>
                {relationModes.map((mode) => {
                  const active = mapRelationMode === mode.value;
                  return (
                    <button
                      key={mode.value}
                      type="button"
                      onClick={() => setMapRelationMode(mode.value)}
                      title={mode.label}
                      aria-label={mode.label}
                      style={{
                        ...iconButtonStyle,
                        fontWeight: 700,
                        fontSize: "14px",
                        background: active ? "var(--vscode-button-background)" : "transparent",
                        color: active ? "var(--vscode-button-foreground)" : "var(--vscode-descriptionForeground)",
                      }}
                    >
                      {mode.symbol}
                    </button>
                  );
                })}
              </div>
              <span style={{ flex: 1 }} />
              <div style={{ display: "flex", gap: "5px", alignItems: "center", flexShrink: 0 }}>
                <button type="button" className="icon-btn" onClick={() => openAddTaskForm(MAP_CREATE_SENTINEL)} title={t("Add task")} aria-label={t("Add task")} style={iconButtonStyle}><PlusIcon /></button>
                <button type="button" className="icon-btn" onClick={cycleTaskView} title={t("Switch task view (currently {0})", taskView === "collapsed" ? t("Collapsed view") : taskView === "full" ? t("Full view") : t("Normal view"))} aria-label={t("Switch task view")} style={iconButtonStyle}><EyeIcon /></button>
              </div>
            </div>
            <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "10px" }}>
              {creatingInMap ? (
                renderAddTaskForm()
              ) : selectedTask ? (
                <>
                  {renderTaskCard(selectedTask)}
                  <div style={{ fontSize: "11px", fontWeight: 700, margin: "10px 0 4px" }}>{t("Relations")}</div>
                  {selectedRelations.length > 0 ? selectedRelations.map((relation) => {
                    const target = boardData.tasks[relation.targetTaskId];
                    return (
                      <div className="lynvo-relation-row" key={relation.relationId}>
                        <div className="lynvo-relation-meta">
                          <strong>{target?.title || t("Missing task")}</strong>
                          <span style={{ color: "var(--vscode-descriptionForeground)" }}>{relationLabels[relation.type]}</span>
                        </div>
                        <button type="button" className="icon-btn" title={t("Break connection")}
                                onClick={() => deleteTaskRelation(relation.ownerId, relation.relationId)}
                                aria-label={t("Break connection")} style={iconButtonStyle}>
                          <BreakLinkIcon />
                        </button>
                      </div>
                    );
                  }) : (
                    <div style={{ color: "var(--vscode-descriptionForeground)", fontSize: "12px" }}>
                      {t("No relations yet.")}
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div style={{ color: "var(--vscode-descriptionForeground)", fontSize: "12px", marginBottom: "2px" }}>
                    {t("No task currently selected.")}
                  </div>
                  <div style={{ color: "var(--vscode-descriptionForeground)", fontSize: "12px" }}>
                    {t("You can add a task with the Plus button.")}
                    <br/>
                    {t("You can use the spacebar to quickly switch the relation type to add.")}
                  </div>
                </>
              )}
            </div>
          </div>
      </div>
    );
  };

  // Board panel: the columns with their task cards, plus the add-column form.
  const renderBoardView = () => {
    if (!boardData) {return null;}

    return (
      <div style={{ ...panelsUniformBackgroundShape, display: "flex", flexDirection: "column", height: "100%", minHeight: 0, gap: "10px" }}>
        <div className="lynvo-actions">
          <div className="lynvo-filters">
            <FilterSearch value={searchTerm} onChange={setSearchTerm} />
            <FilterLabels value={activeFilterLabel} onChange={setActiveFilterLabel} labels={Object.values(boardData.labels ?? {})} />
            <FilterPriorities value={activePriorityFilter} onChange={setActivePriorityFilter} />
            <FilterReset onReset={resetFilters} disabled={!isFiltering} />
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setIsAddingColumn((v) => !v)}
            title={t("Add column")}
            aria-label={t("Add column")}
            style={{
              ...iconButtonStyle,
              width: "32px",
              height: "32px",
              ...(isAddingColumn
                ? { background: "var(--vscode-button-background)", color: "var(--vscode-button-foreground)" }
                : {}),
            }}
          >
            <AddColumnIcon />
          </button>
        </div>
        <div className="lynvo-board" style={{ flex: "1 1 0px", minHeight: 0 }}>
        {sortedColumns.map((col) => {
          const columnTasks = getTasksByStatusFiltered(col.id);
          const lingeringRefs = tasks.filter(
            (t) => t.status === col.id && Boolean(t.codeReference?.todoId),
          ).length;

          return (
            <div
              key={col.id}
              onDragOver={(e) => {
                e.preventDefault();
                if (draggedColumnRef.current) {
                  setDragOverColumnId(col.id);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (draggedColumnRef.current) {
                  handleColumnDrop(col.id);
                } else {
                  handleDrop(e, col.id);
                }
              }}
              onDragEnter={() => {
                dragOverTaskRef.current = null;
              }}
	                style={{
	                  borderTop: `4px solid ${col.color}`,
	                  ...(dragOverColumnId === col.id && draggedColumnRef.current ? { boxShadow: "0 0 0 2px var(--vscode-focusBorder)" } : {}),
	                }}
	                className="lynvo-column"
	              >
              {editingColId === col.id ? (
                <div style={{ display: "flex", gap: "5px", marginBottom: "15px", alignItems: "center", backgroundColor: "var(--vscode-editor-background)", padding: "8px", borderRadius: "6px", position: "sticky", top: "-12px", zIndex: 5, boxShadow: "0 8px 12px -10px rgba(0, 0, 0, 0.75)" }}>
                  <button className="icon-btn" onClick={() => moveColumn(col.id, "left")}>{"<"}</button>
                  <input type="color" value={editColColor} onChange={(e) => setEditColColor(e.target.value)} title={t("Pick column color")} />
                  <input value={editColTitle} onChange={(e) => setEditColTitle(e.target.value)} style={{ flex: 1, padding: "4px", width: "100px" }} />
                  <button className="icon-btn" onClick={() => moveColumn(col.id, "right")}>{">"}</button>
                  <button className="icon-btn" onClick={saveEditColumn} title={t("Save")} aria-label={t("Save")} style={iconButtonStyle}><SaveIcon /></button>
                  <button className="icon-btn" onClick={() => setEditingColId(null)}>X</button>
                </div>
              ) : (
	                  <div className="lynvo-column-header" draggable style={{ cursor: "grab" }} onDragStart={(e) => { if ((e.target as HTMLElement).closest("button, input, select, a")) { e.preventDefault(); return; } handleColumnDragStart(e, col.id); }} onDragEnd={handleColumnDragEnd}>
	                    <h3 className="lynvo-column-title">
	                      <span>{col.title}</span>
	                      <span className="lynvo-count">{columnTasks.length}</span>
	                    </h3>
	                    <div style={{ display: "flex", gap: "5px", alignItems: "center" }}>
                    <button type="button" className="icon-btn" onClick={() => openAddTaskForm(col.id)} title={t("Add task")} aria-label={t("Add task")} style={iconButtonStyle}><PlusIcon /></button>
                    <button type="button" className="icon-btn" onClick={() => vscode.postMessage({ command: "clearColumnTasks", colId: col.id })} title={t("Remove all tasks")} aria-label={t("Remove all tasks")} style={iconButtonStyle}><BroomIcon /></button>
                    <button type="button" className="icon-btn" onClick={cycleTaskView} title={t("Switch task view (currently {0})", taskView === "collapsed" ? t("Collapsed view") : taskView === "full" ? t("Full view") : t("Normal view"))} aria-label={t("Switch task view")} style={iconButtonStyle}><EyeIcon /></button>
                    <span aria-hidden="true" style={{ width: "1px", height: "18px", margin: "0 3px", backgroundColor: "var(--lynvo-border, var(--vscode-panel-border, #3a3a3a))" }} />
                    <button className="icon-btn" onClick={() => startEditingColumn(col)} title={t("Edit")} aria-label={t("Edit")} style={iconButtonStyle}><Decoration><EditIcon /></Decoration></button>
                    <button className="icon-btn delete" onClick={() => vscode.postMessage({ command: "deleteColumn", colId: col.id })} title={t("Delete")} aria-label={t("Delete")} style={{ ...iconButtonStyle, color: "var(--vscode-errorForeground)" }}><DeleteIcon /></button>
                  </div>
                </div>
              )}

              {isCompletionColumn(col.title) && lingeringRefs > 0 && (
                <div
                  style={{
                    marginBottom: "12px",
                    padding: "8px 10px",
                    borderRadius: "6px",
                    border: "1px dashed var(--vscode-charts-yellow)",
                    background: "var(--vscode-inputValidation-warningBackground, transparent)",
                    fontSize: "11px",
                    color: "var(--vscode-foreground)",
                  }}
                >
                  <div style={{ marginBottom: "6px" }}>
                    {t("{0} task(s) in this column still link to a TODO in your code.", lingeringRefs)}
                  </div>
                  <button
                    onClick={() =>
                      vscode.postMessage({
                        command: "removeCodeRefsForColumn",
                        colId: col.id,
                      })
                    }
                    title={t("Remove the whole TODO comment from your source files and unlink these tasks. The tasks stay on the board.")}
                    style={{
                      width: "100%",
                      padding: "5px",
                      cursor: "pointer",
                      border: "1px solid var(--vscode-charts-yellow)",
                      background: "transparent",
                      color: "var(--vscode-foreground)",
                      borderRadius: "4px",
                      fontWeight: 600,
                    }}
                  >
                    {t("Remove TODO comments?")}
                  </button>
                </div>
              )}

              {columnTasks.map(renderTaskCard)}

              {addingTaskColId === col.id && renderAddTaskForm()}
            </div>
          );
        })}

        {isAddingColumn && (
          <div style={{ flex: "0 0 240px", display: "flex", justifyContent: "center", alignItems: "flex-start" }}>
            <div ref={createColumnFormRef} style={{ width: "100%", backgroundColor: "var(--vscode-editor-inactiveSelectionBackground)", padding: "12px", borderRadius: "8px" }}>
              <div style={{ display: "flex", gap: "10px", marginBottom: "10px" }}>
                <input type="color" value={newColColor} onChange={(e) => setNewColColor(e.target.value)} />
                <input autoFocus placeholder={t("Column Name")} value={newColTitle} onChange={(e) => setNewColTitle(e.target.value)} style={{ flex: 1, padding: "4px", minWidth: 0 }} />
              </div>
              <div style={{ display: "flex", gap: "5px" }}>
                <button onClick={() => setIsAddingColumn(false)} style={{ flex: 1 }}>{t("Cancel")}</button>
                <button onClick={submitNewColumn} style={{ flex: 1, backgroundColor: "var(--vscode-button-background)", color: "white", border: "none" }}>{t("Create")}</button>
              </div>
            </div>
          </div>
        )}
        </div>
      </div>
    );
  };

  const renderTableView = () => {
    if (!boardData) {return null;}

    // Resolve an identity id to a "displayName@sourceId" label (or the raw id if dangling).
    // Declared before the sort comparator below: the sort runs at render time, so
    // a `const` declared later would still be in the temporal dead zone and crash the panel.
    const identityLabel = (id?: string): string => {
      if (!id) {return "";}
      const identity = boardData.identities?.[id];
      return identity ? `${identity.displayName}@${identity.sourceId}` : `† ${id}`;
    };

    // Sortable columns: alphabetical for names, rank order for priority,
    // numeric for checklist/relation counts, timestamps for due/updated.
    // Tasks with no due date always sort to the end, regardless of direction.
    const sortDirection = tableSortDir === "asc" ? 1 : -1;
    const compareTableTasks = (a: LynvoTask, b: LynvoTask): number => {
      if (tableSortKey === "due") {
        const aHas = a.dueDate !== undefined;
        const bHas = b.dueDate !== undefined;
        if (aHas && bHas) {return sortDirection * (a.dueDate! - b.dueDate!);}
        if (aHas !== bHas) {return aHas ? -1 : 1;}
        return 0;
      }
      let result = 0;
      switch (tableSortKey) {
        case "status":
          result = (boardData.columns[a.status]?.title || "").localeCompare(boardData.columns[b.status]?.title || "");
          break;
        case "priority":
          result = PRIORITY_NAMES_ORDERED.indexOf(a.priority) - PRIORITY_NAMES_ORDERED.indexOf(b.priority);
          break;
        case "checklist":
          result = getChecklistProgress(a).total - getChecklistProgress(b).total;
          break;
        case "assignee":
          // Unassigned tasks always sort to the end; the rest by their identity label (displayName@sourceId).
          {const aAssigned = a.assigneeId !== undefined;
          const bAssigned = b.assigneeId !== undefined;
          if (aAssigned !== bAssigned) {return aAssigned ? -1 : 1;}
          result = identityLabel(a.assigneeId).localeCompare(identityLabel(b.assigneeId));}
          break;
        case "relations":
          result = getRelationCount(a) - getRelationCount(b);
          break;
        case "updated":
          result = a.updatedAt - b.updatedAt;
          break;
        case "task":
        default:
          result = a.title.localeCompare(b.title);
          break;
      }
      return result * sortDirection;
    };

    // Clicking a header sorts by that column; a repeat click toggles the direction.
    const handleTableSort = (key: TableSortKey) => {
      if (tableSortKey === key) {
        setTableSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
      } else {
        setTableSortKey(key);
        setTableSortDir("asc");
      }
    };

    const sortedTableTasks = [...filteredTasks]
      .filter((task) => statusFilter === "" || task.status === statusFilter)
      .sort(compareTableTasks);

    // Jump to a task's row (from a derived relation link) : smooth-scroll to it and flash it.
    // The target must be visible - a row filtered out of the table has nothing to scroll to.
    // This is a convenience feature for the tasks with read-only edge relations (e.g. `blocks`).
    const jumpToTaskRow = (taskId: string) => {
      const row = document.getElementById(`lynvo-table-row-${taskId}`);
      if (!row) {return;}
      row.scrollIntoView({ behavior: "smooth", block: "center" });
      setTableFlashTaskId(taskId);
      if (tableFlashTimeoutRef.current) {window.clearTimeout(tableFlashTimeoutRef.current);}
      tableFlashTimeoutRef.current = window.setTimeout(() => setTableFlashTaskId(null), 1600);
    };

    // Shared cell style for the "Add Task" row: the inputs line up with the table columns.
    // The row is pinned to the bottom of the scroll container; sticky is applied per cell
    // (reliable across browsers, unlike on <tr>), and the opaque background keeps data rows
    // from bleeding through while the row is stuck.
    const addRowCellStyle: React.CSSProperties = {
      position: "sticky",
      bottom: 0,
      zIndex: 1,
      padding: "8px 10px",
      backgroundColor: "var(--vscode-editor-background)",
      borderTop: "1px solid var(--vscode-widget-border)",
    };

    // Grouped parameters for the Table column widths, shared by the header,
    // the data rows, and the pinned add-task row so that every column lines up.
    // Tweak a column's size here and it applies to all three at once.
    const colWidths: Record<string, string> = {
      task: "180px",
      incode: "16px",
      status: "112px",
      priority: "108px",
      due: "128px",
      assignee: "128px",
      checklist: "192px",
      relations: "216px",
      updated: "72px",
      actions: "16px",
    };

    // The Active identity should be listed first in the Assignee dropdown, for convenience.
    const identityList = boardData.identities ? Object.values(boardData.identities) : [];
    const sortedIdentities = activeIdentityId
      ? [
          ...identityList.filter((identity) => identity.id === activeIdentityId),
          ...identityList.filter((identity) => identity.id !== activeIdentityId),
        ]
      : identityList;

    // Relation types the user can set.
    // "blocks" is offered too: it is the reciprocal of "blocked-by" for the same pair
    // (canonicalized on creation, and stored on the target task as "blocked-by").
    const relationTypeOptions: LynvoTaskRelationType[] = ["blocked-by", "blocks", "related", "duplicates"];

    // Title / Description in-place editing: Enter commits via editTask; the other fields
    // are sent unchanged so that only the title/description change.
    const startTextEdit = (task: LynvoTask) =>
      setTableTextEdit({ taskId: task.id, title: task.title, description: task.description || "" });
    const commitTextEdit = () => {
      if (!tableTextEdit) {return;}
      const title = tableTextEdit.title.trim();
      const task = boardData.tasks[tableTextEdit.taskId];
      if (!title || !task) {setTableTextEdit(null);return;}
      vscode.postMessage({
        command: "editTask",
        taskId: task.id,
        title,
        description: tableTextEdit.description,
        labelIds: task.labelIds || [],
        priority: task.priority,
        dueDate: task.dueDate,
      });
      setTableTextEdit(null);
    };

    // Relation editing updates the stored edge in place (updateTaskRelation);
    // derived edges are read-only - there is no stored edge to update on this task.
    type RelationView = ReturnType<typeof fullRelationsForTask>[number];
    const updateRelationType = (taskId: string, relation: RelationView, newType: LynvoTaskRelationType) => {
      if (newType === relation.type) {return;}
      if (newType === "blocks") {
        // "blocks" is the reciprocal of "blocked-by" : for the same pair it is the same stored edge.
        if (relation.type === "blocked-by") {return;}
        // Otherwise the stored edge moves to the target task, so it cannot be updated in place :
        // delete the stored edge, then create the "blocks" edge (canonicalized on the target).
        vscode.postMessage({ command: "deleteTaskRelation", ownerId: relation.ownerId, relationId: relation.relationId });
        vscode.postMessage({ command: "addTaskRelation", taskId, targetTaskId: relation.targetTaskId, relationType: "blocks" });
        return;
      }
      vscode.postMessage({ command: "updateTaskRelation", ownerId: relation.ownerId, taskId, relationId: relation.relationId, newType });
    };
    const updateRelationTarget = (taskId: string, relation: RelationView, newTargetId: string) => {
      if (!newTargetId || newTargetId === relation.targetTaskId) {return;}
      vscode.postMessage({ command: "updateTaskRelation", ownerId: relation.ownerId, taskId, relationId: relation.relationId, newTargetTaskId: newTargetId });
    };
    const addNewRelation = (taskId: string, type: LynvoTaskRelationType, targetTaskId: string) => {
      if (!targetTaskId || targetTaskId === taskId) {return;}
      vscode.postMessage({ command: "addTaskRelation", taskId, targetTaskId, relationType: type });
      setTableNewRelation(null);
    };

    // Column visibility toggles (the Title column is always visible).
    // The Title, In-code and Delete columns are essential and have no toggle.
    const tableColumnToggles: Array<{ key: string; label: string }> = [
      { key: "status", label: t("Status") },
      { key: "priority", label: t("Priority") },
      { key: "due", label: t("Due") },
      { key: "assignee", label: t("Assignee") },
      { key: "checklist", label: t("Checklist") },
      { key: "relations", label: t("Relations") },
      { key: "updated", label: t("Updated") },
    ];
    const isColumnHidden = (key: string) => tableHiddenColumns.includes(key);
    const toggleColumnVisibility = (key: string) =>
      setTableHiddenColumns((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));

    // Small icon-button style used for the per-row inline controls.
    // The fixed width overrides the 26px .icon-btn box so the inline rows stay compact,
    // and keeps every inline button (×, +, pen, trash...) the same width, so they line up.
    // No inline color on purpose : the `.icon-btn.delete:hover` CSS rule must be able to
    // recolor the `×` buttons on hover (inline styles would override the :hover rule).
    const inlineBtn: React.CSSProperties = {
      border: "none",
      background: "transparent",
      padding: "0 2px",
      cursor: "pointer",
      fontSize: "13px",
      lineHeight: 1,
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      flex: "0 0 auto",
      width: "18px",
      minWidth: 0,
      minHeight: 0,
    };

    return (
      <div style={{ ...panelsUniformBackgroundShape, height: "100%", minHeight: 0, display: "flex", flexDirection: "column", gap: "10px" }}>
        <div className="lynvo-actions">
          <div className="lynvo-filters">
            <FilterSearch value={searchTerm} onChange={setSearchTerm} />
            <FilterLabels value={activeFilterLabel} onChange={setActiveFilterLabel} labels={Object.values(boardData.labels ?? {})} />
            <FilterPriorities value={activePriorityFilter} onChange={setActivePriorityFilter} />
            <FilterStatuses value={statusFilter} onChange={setStatusFilter} columns={sortedColumns} />
            <FilterReset onReset={resetFilters} disabled={!isFiltering} />
          </div>
          {/* Column visibility toggles: at the right of the Filters; wrap under them when the window shrinks. */}
          <div style={{ display: "flex", gap: "4px", flexWrap: "wrap", alignItems: "center" }}>
            {tableColumnToggles.map((col) => {
              const visible = !isColumnHidden(col.key);
              return (
                <button
                  key={col.key}
                  type="button"
                  onClick={() => toggleColumnVisibility(col.key)}
                  title={col.label}
                  aria-label={col.label}
                  aria-pressed={visible}
                  style={{ border: "1px solid var(--vscode-widget-border)", background: visible ? "var(--vscode-button-background)" : "transparent", color: visible ? "var(--vscode-button-foreground)" : "var(--vscode-descriptionForeground)", padding: "3px 6px", cursor: "pointer", fontSize: "11px", display: "inline-flex", alignItems: "center", gap: "3px", whiteSpace: "nowrap" }}
                >
                  {col.label}
                </button>
              );
            })}
          </div>
        </div>
        <div style={{ flex: "1 1 0px", minHeight: 0, overflow: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", minWidth: "1240px" }}>
          <thead style={{ position: "sticky", top: 0, backgroundColor: "var(--vscode-editor-background)", zIndex: 2 }}>
            <tr>
              {([
                { key: "task", label: t("Task") },
                { key: "incode", label: "", sortable: false },
                { key: "status", label: t("Status") },
                { key: "priority", label: t("Priority") },
                { key: "due", label: t("Due") },
                { key: "assignee", label: t("Assignee") },
                { key: "checklist", label: t("Checklist") },
                { key: "relations", label: t("Relations") },
                { key: "updated", label: t("Updated") },
              ] as { key: string; label: string; sortable?: boolean }[]).map((header) => {
                const active = header.sortable !== false && tableSortKey === header.key;
                return (
                  <th
                    key={header.key}
                    style={{
                      textAlign: "left",
                      padding: "10px",
                      width: colWidths[header.key],
                      maxWidth: colWidths[header.key],
                      borderBottom: "1px solid var(--vscode-widget-border)",
                      display: isColumnHidden(header.key) ? "none" : undefined,
                    }}
                  >
                    {header.sortable !== false ? (
                    <button
                      type="button"
                      onClick={() => handleTableSort(header.key as TableSortKey)}
                      style={{
                        padding: 0,
                        border: "none",
                        background: "transparent",
                        cursor: "pointer",
                        textAlign: "left",
                        fontSize: "11px",
                        fontWeight: active ? 700 : 600,
                        color: active ? "var(--vscode-foreground)" : "var(--vscode-descriptionForeground)",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {header.label}
                      {active && <span aria-hidden="true" style={{ marginLeft: "4px" }}>{tableSortDir === "asc" ? "▲" : "▼"}</span>}
                    </button>
                    ) : (
                      /* Non-sortable headers (e.g. In-code) : plain label, styled like an inactive sort button. */
                      <span style={{ fontSize: "11px", fontWeight: 600, color: "var(--vscode-descriptionForeground)", whiteSpace: "nowrap" }}>{header.label}</span>
                    )}
                  </th>
                );
              })}
              <th style={{ width: colWidths.actions, padding: "10px", borderBottom: "1px solid var(--vscode-widget-border)", display: isColumnHidden("actions") ? "none" : undefined }} aria-label={t("Delete")} />
            </tr>
          </thead>
          <tbody>
            {sortedTableTasks.map((task) => {
              const taskChecklist = task.checklist || [];
              const taskRelations = fullRelationsForTask(boardData, task.id);
              return (
                <tr id={`lynvo-table-row-${task.id}`} key={task.id} style={{ borderBottom: "1px solid var(--vscode-widget-border)", height: "86px", backgroundColor: tableFlashTaskId === task.id ? "var(--vscode-editor-hoverBackground, #2a2a2a)" : undefined }}>
                  {/* Task: title + description, with a Pen to edit both inline (Pen -> x to cancel, Enter saves). */}
                  <td style={{ padding: "16px 10px", verticalAlign: "top", width: colWidths.task, maxWidth: colWidths.task }}>
                    {tableTextEdit && tableTextEdit.taskId === task.id ? (
                      <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                        <div style={{ display: "flex", gap: "4px", alignItems: "flex-start" }}>
                          <input
                            value={tableTextEdit.title}
                            onChange={(e) => setTableTextEdit({ ...tableTextEdit, title: e.target.value })}
                            onKeyDown={(e) => { if (e.key === "Enter") { commitTextEdit(); } }}
                            style={{ flex: 1, minWidth: 0, padding: "4px" }}
                            aria-label={t("Task title")}
                          />
                          <button type="button" className="icon-btn" onClick={() => setTableTextEdit(null)} title={t("Cancel")} aria-label={t("Cancel")} style={inlineBtn}><CrossIcon /></button>
                        </div>
                        <textarea
                          value={tableTextEdit.description}
                          onChange={(e) => setTableTextEdit({ ...tableTextEdit, description: e.target.value })}
                          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); commitTextEdit(); } }}
                          rows={2}
                          style={{ flex: 1, minWidth: 0, padding: "4px", resize: "vertical" }}
                          aria-label={t("Description")}
                        />
                      </div>
                    ) : (
                      <div style={{ display: "flex", gap: "4px", alignItems: "flex-start" }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div title={task.title} style={{ fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{task.title}</div>
                          <div style={{ fontSize: "11px", color: "var(--vscode-descriptionForeground)", marginTop: "4px", maxHeight: "45px", overflowY: "auto" }}>{task.description || <em>{t("NA")}</em>}</div>
                        </div>
                        <button type="button" className="icon-btn" onClick={() => startTextEdit(task)} title={t("Edit")} aria-label={t("Edit")} style={inlineBtn}><EditIcon /></button>
                      </div>
                    )}
                  </td>
                  {/* In-code link. */}
                  <td style={{ padding: "2px", verticalAlign: "top", textAlign: "center", width: colWidths.incode, display: isColumnHidden("incode") ? "none" : undefined }}>
                    {task.codeReference && (
                      <button type="button" className="icon-btn" 
                          onClick={() => vscode.postMessage({
                                        command: "openCode",
                                        filePath: task.codeReference!.filePath,
                                        ...(task.codeReference!.todoId ?
                                          { todoId: task.codeReference!.todoId }
                                          : { lineStart: task.codeReference!.lineStart, lineEnd: task.codeReference!.lineEnd })
                                      })}
                          title={t("Open in editor")}
                          aria-label={t("Open in editor")}
                          style={{...inlineBtn, paddingTop: "15px"}}>
                        <LinkIcon />
                      </button>
                    )}
                  </td>
                  {/* Status dropdown. */}
                  <td style={{ padding: "10px", verticalAlign: "top", width: colWidths.status, display: isColumnHidden("status") ? "none" : undefined }}>
                    <select
                      value={task.status}
                      onChange={(e) => vscode.postMessage({ command: "updateTaskStatus", taskId: task.id, newStatus: e.target.value })}
                      style={{ padding: "5px", width: "100%" }}
                      aria-label={t("Status")}
                    >
                      {sortedColumns.map((column) => (
                        <option key={column.id} value={column.id}>{column.title}</option>
                      ))}
                    </select>
                  </td>
                  {/* Priority dropdown. */}
                  <td style={{ padding: "10px", verticalAlign: "top", width: colWidths.priority, display: isColumnHidden("priority") ? "none" : undefined }}>
                    <select
                      value={task.priority}
                      onChange={(e) => vscode.postMessage({ command: "setTaskPriority", taskId: task.id, priority: e.target.value as Priority })}
                      style={{ padding: "5px", width: "100%", color: priorityColors[task.priority], fontWeight: 700 }}
                      aria-label={t("Priority")}
                    >
                      {PRIORITY_NAMES_ORDERED.map((p) => (
                        <option key={p} value={p}>{t(p)}</option>
                      ))}
                    </select>
                  </td>
                  {/* Due date: click to open a date picker. */}
                  <td style={{ padding: "10px", verticalAlign: "top", width: colWidths.due, maxWidth: colWidths.due, display: isColumnHidden("due") ? "none" : undefined }}>
                    {tableDueEditTaskId === task.id ? (
                      <input
                        type="date"
                        defaultValue={toDateInputValue(task.dueDate)}
                        onBlur={(e) => { vscode.postMessage({ command: "setTaskDueDate", taskId: task.id, dueDate: fromDateInputValue(e.currentTarget.value) }); setTableDueEditTaskId(null); }}
                        onKeyDown={(e) => { if (e.key === "Enter") { (e.target as HTMLInputElement).blur(); } }}
                        style={{ padding: "4px", width: "100%" }}
                        aria-label={t("Due")}
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => setTableDueEditTaskId(task.id)}
                        title={t("Due")}
                        aria-label={t("Due")}
                        // maxWidth + overflow keep the content shrinkable so that the column can actually
                        // reach colWidths.due (the date text clips instead of stretching the cell).
                        style={{ border: "none", background: "transparent", padding: "2px", cursor: "pointer", color: task.dueDate && task.dueDate < Date.now() ? "#f85149" : "var(--vscode-foreground)", fontSize: "12px", whiteSpace: "nowrap", display: "inline-flex", alignItems: "center", gap: "4px", maxWidth: "100%", overflow: "hidden" }}
                      >
                        <CalendarIcon />
                        {task.dueDate ? formatDateString(task.dueDate, dateFormat) : <em>{t("NA")}</em>}
                      </button>
                    )}
                  </td>
                  {/* Assignee dropdown: the active identity is offered first. */}
                  <td style={{ padding: "10px", verticalAlign: "top", width: colWidths.assignee, display: isColumnHidden("assignee") ? "none" : undefined }}>
                    <select
                      value={task.assigneeId || ""}
                      onChange={(e) => vscode.postMessage({ command: "assignTask", taskId: task.id, identityId: e.target.value || undefined })}
                      style={{ padding: "5px", width: "100%", fontSize: "12px" }}
                      aria-label={t("Assignee")}
                      title={identityLabel(task.assigneeId) || ""}
                    >
                      <option value="">{t("Unassigned")}</option>
                      {sortedIdentities.map((identity) => (
                        <option key={identity.id} value={identity.id}>{identityLabel(identity.id)}</option>
                      ))}
                    </select>
                  </td>
                  {/* Checklist: checkable rows + inline add. */}
                  <td style={{ padding: "10px", verticalAlign: "top", width: colWidths.checklist, maxWidth: colWidths.checklist, display: isColumnHidden("checklist") ? "none" : undefined }}>
                    <div style={{ maxHeight: "56px", overflowY: "auto" }}>
                      {taskChecklist.map((item) => (
                        <div key={item.id} style={{ display: "flex", alignItems: "center", gap: "4px", paddingBottom: "2px", whiteSpace: "nowrap", fontSize: "11px", lineHeight: "1.2" }}>
                          <input
                            type="checkbox"
                            checked={item.done}
                            onChange={() => vscode.postMessage({ command: "updateChecklistItem", taskId: task.id, itemId: item.id, done: !item.done })}
                            aria-label={t("Done")}
                            style={{ margin: 0, flex: "0 0 auto" }}
                          />
                          <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", color: item.done ? "var(--vscode-descriptionForeground)" : "inherit" }}>{item.text}</span>
                          <button type="button" className="icon-btn delete" onClick={() => vscode.postMessage({ command: "deleteChecklistItem", taskId: task.id, itemId: item.id })} title={t("Delete")} aria-label={t("Delete")} style={inlineBtn}><span aria-hidden="true">×</span></button>
                        </div>
                      ))}
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: "3px", marginTop: "4px" }}>
                      <input
                        value={tableNewChecklist && tableNewChecklist.taskId === task.id ? tableNewChecklist.text : ""}
                        onChange={(e) => setTableNewChecklist({ taskId: task.id, text: e.target.value })}
                        onKeyDown={(e) => { const text = (e.target as HTMLInputElement).value.trim(); if (e.key === "Enter" && text) { vscode.postMessage({ command: "addChecklistItem", taskId: task.id, text }); setTableNewChecklist(null); } }}
                        placeholder={t("Add checklist item...")}
                        style={{ flex: 1, minWidth: 0, padding: "3px", fontSize: "11px" }}
                        aria-label={t("Add checklist item...")}
                      />
                      <button type="button" className="icon-btn" onClick={() => { const text = (tableNewChecklist && tableNewChecklist.taskId === task.id ? tableNewChecklist.text : "").trim(); if (text) { vscode.postMessage({ command: "addChecklistItem", taskId: task.id, text }); setTableNewChecklist(null); } }} title={t("Add")} aria-label={t("Add")} style={inlineBtn}><PlusIcon /></button>
                    </div>
                  </td>
                  {/* Relations: type + target as direct dropdowns (in-place update) + delete; inline add below. */}
                  <td style={{ padding: "14px", verticalAlign: "top", width: colWidths.relations, maxWidth: colWidths.relations, display: isColumnHidden("relations") ? "none" : undefined }}>
                    <div style={{ maxHeight: "56px", overflowY: "auto" }}>
                      {taskRelations.length === 0 ? (
                        <span style={{ color: "var(--vscode-descriptionForeground)" }}><em>{t("NA")}</em></span>
                      ) : (
                        taskRelations.map((relation) => {
                          const target = boardData.tasks[relation.targetTaskId];
                          const otherTasks = Object.values(boardData.tasks).filter((candidate) => candidate.id !== task.id);
                          return (
                            <div key={relation.relationId} style={{ display: "flex", alignItems: "center", gap: "3px", whiteSpace: "nowrap", fontSize: "11px", marginBottom: "2px" }}>
                              {relation.derived ? (
                                /* Derived edges are read-only : render them as an anchor that jumps to the referenced task's row. */
                                <span
                                  className="lynvo-relation-anchor"
                                  role="link"
                                  tabIndex={0}
                                  onClick={() => jumpToTaskRow(relation.targetTaskId)}
                                  onKeyDown={(e) => { if (e.key === "Enter") { jumpToTaskRow(relation.targetTaskId); } }}
                                  title={t("Go to task")}
                                  style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", cursor: "pointer" }}
                                >
                                  <span style={{ color: "var(--vscode-descriptionForeground)" }}>{relationLabels[relation.type]}</span>{" "}
                                  <span style={{ color: "var(--vscode-textLink-foreground, #3794ff)" }}>{target?.title || t("Missing task")}</span>
                                </span>
                              ) : (
                                <>
                                  <select value={relation.type} onChange={(e) => updateRelationType(task.id, relation, e.target.value as LynvoTaskRelationType)} style={{ padding: "2px", maxWidth: "76px", flex: "0 0 auto" }} aria-label={t("Relation type")}>
                                    {/* "blocks" is the same canonical edge as a stored "blocked-by" for the same pair : not offerable on such an edge. */}
                                    {(relation.type === "blocked-by" ? relationTypeOptions.filter((rt) => rt !== "blocks") : relationTypeOptions).map((rt) => (<option key={rt} value={rt}>{relationLabels[rt]}</option>))}
                                  </select>
                                  <select value={relation.targetTaskId} onChange={(e) => updateRelationTarget(task.id, relation, e.target.value)} style={{ padding: "2px", flex: 1, minWidth: 0 }} aria-label={t("Related task")}>
                                    {otherTasks.map((other) => (<option key={other.id} value={other.id}>{other.title}</option>))}
                                  </select>
                                </>
                              )}
                              <button type="button" className="icon-btn delete" onClick={() => vscode.postMessage({ command: "deleteTaskRelation", ownerId: relation.ownerId, relationId: relation.relationId })} title={t("Delete")} aria-label={t("Delete")} style={inlineBtn}><span aria-hidden="true">×</span></button>
                            </div>
                          );
                        })
                      )}
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: "3px", marginTop: "4px" }}>
                      <select
                        value={tableNewRelation && tableNewRelation.taskId === task.id ? tableNewRelation.type : "related"}
                        onChange={(e) => setTableNewRelation({ taskId: task.id, type: e.target.value as LynvoTaskRelationType, targetTaskId: tableNewRelation && tableNewRelation.taskId === task.id ? tableNewRelation.targetTaskId : "" })}
                        style={{ padding: "2px", maxWidth: "76px", flex: "0 0 auto", fontSize: "11px" }}
                        aria-label={t("Relation type")}
                      >
                        {relationTypeOptions.map((rt) => (<option key={rt} value={rt}>{relationLabels[rt]}</option>))}
                      </select>
                      <select
                        value={tableNewRelation && tableNewRelation.taskId === task.id ? tableNewRelation.targetTaskId : ""}
                        onChange={(e) => setTableNewRelation({ taskId: task.id, type: tableNewRelation && tableNewRelation.taskId === task.id ? tableNewRelation.type : "related", targetTaskId: e.target.value })}
                        style={{ padding: "2px", flex: 1, minWidth: 0, fontSize: "11px" }}
                        aria-label={t("Related task")}
                      >
                        <option value="">{t("Select task...")}</option>
                        {/* A pair carries at most one stored edge : already-linked tasks (any relation, either direction) are not offerable. */}
                        {Object.values(boardData.tasks).filter((candidate) => candidate.id !== task.id && !hasRelationBetween(boardData, task.id, candidate.id)).map((other) => (<option key={other.id} value={other.id}>{other.title}</option>))}
                      </select>
                      <button type="button" className="icon-btn" onClick={() => { const nr = tableNewRelation && tableNewRelation.taskId === task.id ? tableNewRelation : null; if (nr) { addNewRelation(task.id, nr.type, nr.targetTaskId); } }} title={t("Add")} aria-label={t("Add")} style={inlineBtn}><PlusIcon /></button>
                    </div>
                  </td>
                  {/* Updated timestamp. */}
                  <td style={{ width: colWidths.updated, maxWidth: colWidths.updated, padding: "14px 10px", verticalAlign: "top", fontSize: "11px", color: "var(--vscode-descriptionForeground)", display: isColumnHidden("updated") ? "none" : undefined }}>
                    {formatDateTime(task.updatedAt, dateFormat)}
                  </td>
                  {/* Delete. */}
                  <td style={{ padding: "10px", verticalAlign: "top", textAlign: "center", width: colWidths.actions, display: isColumnHidden("actions") ? "none" : undefined }}>
                    <button type="button" className="icon-btn delete" onClick={() => vscode.postMessage({ command: "deleteTask", taskId: task.id })} title={t("Delete")} aria-label={t("Delete")} style={{ ...inlineBtn, color: "var(--vscode-errorForeground)" }}><DeleteIcon /></button>
                  </td>
                </tr>
              );
            })}
            {sortedTableTasks.length === 0 && (
              <tr>
                <td colSpan={10 - tableHiddenColumns.length} style={{ padding: "24px", color: "var(--vscode-descriptionForeground)", textAlign: "center" }}>
                  {t("No tasks match the current filters.")}
                </td>
              </tr>
            )}
            {/* Creation row - pinned to the bottom of the table, always accessible. */}
            {/* The Add Task row reuses the same colWidths as the data rows so every input lines up. */}
            <tr>
              <td style={{ ...addRowCellStyle, width: colWidths.task }}>
                <input
                  placeholder={t("Task title...")}
                  value={quickTaskTitle}
                  onChange={(e) => setQuickTaskTitle(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") {submitQuickTask();} }}
                  style={{ width: "100%", padding: "5px" }}
                  aria-label={t("Task title...")}
                />
              </td>
              <td style={{ ...addRowCellStyle, width: colWidths.incode, display: isColumnHidden("incode") ? "none" : undefined }}></td>
              <td style={{ ...addRowCellStyle, width: colWidths.status, display: isColumnHidden("status") ? "none" : undefined }}>
                <select value={quickTaskStatus || sortedColumns[0]?.id || ""} onChange={(e) => setQuickTaskStatus(e.target.value)} style={{ padding: "5px", width: "100%" }} aria-label={t("Status")}>
                  {sortedColumns.map((col) => (
                    <option key={col.id} value={col.id}>{col.title}</option>
                  ))}
                </select>
              </td>
              <td style={{ ...addRowCellStyle, width: colWidths.priority, display: isColumnHidden("priority") ? "none" : undefined }}>
                <select value={quickTaskPriority} onChange={(e) => setQuickTaskPriority(e.target.value as Priority)} style={{ padding: "5px", width: "100%" }} aria-label={t("Priority")}>
                  {PRIORITY_NAMES_ORDERED.map((p) => (
                    <option key={p} value={p}>{t(p)}</option>
                  ))}
                </select>
              </td>
              <td style={{ ...addRowCellStyle, width: colWidths.due, maxWidth: colWidths.due, display: isColumnHidden("due") ? "none" : undefined }}>
                <input
                  type="date"
                  value={quickTaskDueDate}
                  onChange={(e) => setQuickTaskDueDate(e.target.value)}
                  style={{ padding: "5px", width: "100%" }}
                  aria-label={t("Due")}
                />
              </td>
              <td style={{ ...addRowCellStyle, width: colWidths.assignee, display: isColumnHidden("assignee") ? "none" : undefined }}>
                <select value={quickTaskAssignee} onChange={(e) => setQuickTaskAssignee(e.target.value)} style={{ padding: "5px", width: "100%", fontSize: "12px" }} aria-label={t("Assignee")}>
                  <option value="">{t("Unassigned")}</option>
                  {sortedIdentities.map((identity) => (<option key={identity.id} value={identity.id}>{identityLabel(identity.id)}</option>))}
                </select>
              </td>
              <td style={{ ...addRowCellStyle, width: colWidths.checklist, display: isColumnHidden("checklist") ? "none" : undefined }}></td>
              <td style={{ ...addRowCellStyle, width: colWidths.relations, display: isColumnHidden("relations") ? "none" : undefined }}></td>
              <td style={{ ...addRowCellStyle, width: colWidths.updated, display: isColumnHidden("updated") ? "none" : undefined }}></td>
              <td style={{ ...addRowCellStyle, width: colWidths.actions, textAlign: "center", display: isColumnHidden("actions") ? "none" : undefined }}>
                <button type="button" className="icon-btn" style={iconButtonStyle} onClick={submitQuickTask} disabled={!quickTaskTitle.trim()} title={t("Add task")} aria-label={t("Add task")}><PlusIcon /></button>
              </td>
            </tr>
          </tbody>
        </table>
        </div>
      </div>
    );
  };

  const renderActivityView = () => {
    const getActivityColor = (type: LynvoActivity["type"]) => {
      if (type.includes("deleted") || type.includes("removed")) {return "#f85149";}
      if (type.includes("created") || type.includes("added") || type.includes("completed")) {return "#3fb950";}
      if (type.includes("moved")) {return "#58a6ff";}
      if (type.includes("renamed")) {return "#d29922";}
      return "var(--vscode-descriptionForeground)";
    };

	    return (
	      <div style={{ ...panelsUniformBackgroundShape, flex: 1, overflowY: "auto", border: "1px solid var(--vscode-widget-border)" }} >
	        {activityItems.length > 0 && (
	          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", padding: "13px 9px", borderBottom: "1px solid var(--vscode-widget-border)", position: "sticky", top: 0, backgroundColor: "var(--vscode-editor-background)", zIndex: 1 }}>
	            <select
	              value={activityTypeFilter}
	              onChange={(e) => setActivityTypeFilter(e.target.value)}
	              style={{ padding: "5px", minWidth: "170px" }}
	            >
	              <option value="">{t("All activity types")}</option>
	              {activityTypes.map((type) => (
	                <option key={type} value={type}>
	                  {t(type)}
	                </option>
	              ))}
	            </select>
	            <select
	              value={activityUserFilter}
	              onChange={(e) => setActivityUserFilter(e.target.value)}
	              style={{ padding: "5px", minWidth: "150px" }}
	            >
	              <option value="">{t("All users")}</option>
	              {activityUsers.map((user) => (
	                <option key={user} value={user}>
	                  {user}
	                </option>
	              ))}
	            </select>
	            {(activityTypeFilter || activityUserFilter) && (
	              <button
	                onClick={() => {
	                  setActivityTypeFilter("");
	                  setActivityUserFilter("");
	                }}
	              >
	                {t("Clear")}
	              </button>
	            )}
	            <button
	              type="button"
	              className="icon-btn delete"
	              onClick={() => vscode.postMessage({ command: "clearActivities" })}
	              title={t("Clear all activities")}
	              aria-label={t("Clear all activities")}
	              style={{ ...iconButtonStyle, marginLeft: "auto", color: "var(--vscode-errorForeground)" }}
	            >
	              <DeleteIcon />
	            </button>
	          </div>
	        )}
	        {activityItems.length === 0 ? (
	          <div style={{ padding: "28px", textAlign: "center", color: "var(--vscode-descriptionForeground)" }}>
	            {t("No activity yet.")}
	          </div>
	        ) : filteredActivityItems.length === 0 ? (
	          <div style={{ padding: "28px", textAlign: "center", color: "var(--vscode-descriptionForeground)" }}>
	            {t("No activity matches the current filters.")}
	          </div>
	        ) : (
	          filteredActivityItems.map((item) => {
            const color = getActivityColor(item.type);
            return (
              <div
                key={item.id}
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr auto",
                  gap: "12px",
                  padding: "12px 14px",
                  borderBottom: "1px solid var(--vscode-widget-border)",
                  alignItems: "start",
                }}
              >
                <div>
                  <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap", fontSize: "13px", color: "var(--vscode-foreground)" }}>
                    <span
                      style={{
                        fontSize: "11px",
                        fontWeight: 600,
                        lineHeight: "16px",
                        color,
                        border: `1px solid ${color}`,
                        borderRadius: "999px",
                        padding: "1px 8px",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {t(item.type)}
                    </span>
                    <span>{item.message}</span>
                  </div>
                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginTop: "4px", fontSize: "11px", color: "var(--vscode-descriptionForeground)" }}>
                    <span>{actorDisplayName(item.actor)}</span>
                  </div>
                </div>
                <div style={{ fontSize: "11px", color: "var(--vscode-descriptionForeground)", whiteSpace: "nowrap" }}>
                  {formatDateTime(item.createdAt, dateFormat)}
                </div>
              </div>
            );
          })
        )}
      </div>
    );
  };

  const renderConflictsView = () => (
    <div style={{ ...panelsUniformBackgroundShape, flex: 1, overflowY: "auto", border: "1px solid var(--vscode-widget-border)" }}>
      {unresolvedConflicts.length === 0 ? (
        <div style={{ padding: "28px", textAlign: "center", color: "var(--vscode-descriptionForeground)" }}>
          {t("No unresolved conflicts.")}
        </div>
      ) : (
        unresolvedConflicts.map((conflict) => {
          const task = boardData?.tasks[conflict.entityId];
          return (
            <div key={conflict.id} style={{ padding: "14px", borderBottom: "1px solid var(--vscode-widget-border)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: "12px", marginBottom: "8px" }}>
                <div>
                  <div style={{ fontWeight: 700 }}>{task?.title || conflict.entityId}</div>
                  <div style={{ fontSize: "11px", color: "var(--vscode-descriptionForeground)" }}>
                    {t("Field")}: {conflict.field}
                  </div>
                </div>
                <div style={{ fontSize: "11px", color: "var(--vscode-descriptionForeground)" }}>
                  {formatDateTime(conflict.createdAt, dateFormat)}
                </div>
	              </div>
	              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px", marginBottom: "10px" }}>
	                <div style={{ border: "1px solid var(--vscode-widget-border)", borderRadius: "6px", padding: "8px" }}>
	                  <div style={{ fontSize: "10px", color: "var(--vscode-descriptionForeground)", marginBottom: "4px" }}>{t("Local")}</div>
	                  <div style={{ whiteSpace: "pre-wrap", fontSize: "12px" }}>{formatConflictValue(conflict.localValue)}</div>
	                </div>
	                <div style={{ border: "1px solid var(--vscode-widget-border)", borderRadius: "6px", padding: "8px" }}>
	                  <div style={{ fontSize: "10px", color: "var(--vscode-descriptionForeground)", marginBottom: "4px" }}>{t("Remote")}</div>
	                  <div style={{ whiteSpace: "pre-wrap", fontSize: "12px" }}>{formatConflictValue(conflict.remoteValue)}</div>
	                </div>
	              </div>
	              {renderConflictDiff(conflict.localValue, conflict.remoteValue)}
	              <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
                <button
                  onClick={() =>
                    vscode.postMessage({
                      command: "resolveConflict",
                      conflictId: conflict.id,
                      resolution: "local",
                    })
                  }
                >
                  {t("Keep Local")}
                </button>
                <button
                  onClick={() =>
                    vscode.postMessage({
                      command: "resolveConflict",
                      conflictId: conflict.id,
                      resolution: "remote",
                    })
                  }
                  style={{ backgroundColor: "var(--vscode-button-background)", color: "white", border: "none" }}
                >
                  {t("Use Remote")}
                </button>
              </div>
            </div>
          );
        })
      )}
    </div>
  );

  return (
    <div className="lynvo-shell">
      <style>{lynvoStyles}</style>
      <div className="lynvo-metrics">
        <div className="lynvo-stat">
          <div className="lynvo-stat-label">{t("Total tasks")}</div>
          <div className="lynvo-stat-value">{metrics.total}</div>
        </div>
        <div className="lynvo-stat">
          <div className="lynvo-stat-label">{t("Completed")}</div>
          <div className="lynvo-stat-value">{metrics.completed}</div>
        </div>
        <div className="lynvo-stat">
          <div className="lynvo-stat-label">{t("Overdue")}</div>
          <div className="lynvo-stat-value" style={{ color: metrics.overdue ? "#f85149" : "inherit" }}>
            {metrics.overdue}
          </div>
        </div>
        <div className="lynvo-stat">
          <div className="lynvo-stat-label">{t("Completion rate")}</div>
          <div className="lynvo-stat-value">{metrics.completionRate}%</div>
        </div>
      </div>

      <div className="lynvo-toolbar">
        <div className="lynvo-nav">
          <div className="lynvo-brand">
            <span className="lynvo-brand-mark" aria-hidden="true" />
            <span>Lynvo</span>
          </div>
          {LYNVO_PANELS
            .filter((panel) => isPanelVisible(panel.id, visiblePanels))
            .map((panel) => (
            <button
              key={panel.id}
              onClick={() => setActiveView(panel.id)}
              className={`lynvo-tab${currentView === panel.id ? " active" : ""}`}
            >
              {panel.id === "conflicts" && unresolvedConflicts.length > 0
                ? `${t("Conflicts")} (${unresolvedConflicts.length})`
                : t(panel.name)}
            </button>
          ))}

          <button
            onClick={triggerSync}
            disabled={isSyncing}
            style={{
              padding: "5px 10px",
              cursor: isSyncing ? "wait" : "pointer",
              fontWeight: "bold",
            }}
          >
            {isSyncing ? t("Syncing...") : t("Sync Team")}
          </button>
          {remotePending && (
            <span
              title={t("Remote board updates are available. Click Sync Team to pull them.")}
              style={{
                fontSize: "11px",
                border: "1px solid var(--vscode-charts-yellow)",
                color: "var(--vscode-charts-yellow)",
                background: "var(--vscode-inputValidation-warningBackground, transparent)",
                borderRadius: "999px",
                padding: "3px 8px",
                textTransform: "uppercase",
                fontWeight: 700,
              }}
            >
              {t("Updates available")}
            </span>
          )}
          <span
            title={boardData?.sync?.message || syncStatus}
            style={{
              fontSize: "11px",
              border: `1px solid ${syncColor}`,
              color: syncColor,
              borderRadius: "999px",
              padding: "3px 8px",
              textTransform: "uppercase",
              fontWeight: 700,
            }}
          >
            {syncStatus}
          </span>
          {activeUsers.length > 0 && (
            <span
              title={activeUsers.map((user) => presenceDisplayName(user.identityId, (boardData?.users || {})[user.identityId])).join(", ")}
              style={{
                fontSize: "11px",
                border: "1px solid var(--vscode-widget-border)",
                color: "var(--vscode-descriptionForeground)",
                borderRadius: "999px",
                padding: "3px 8px",
                fontWeight: 700,
              }}
            >
              {t("{0} online", activeUsers.length)}
            </span>
          )}
        </div>

      </div>

      {boardData && currentView === "board" && renderBoardView()}

      {boardData && currentView === "table" && renderTableView()}
      {boardData && currentView === "map" && renderMapView()}
      {boardData && currentView === "calendar" && renderCalendarView()}
      {boardData && currentView === "eisenhower" && renderEisenhowerView()}
      {boardData && currentView === "activity" && renderActivityView()}
      {boardData && currentView === "conflicts" && renderConflictsView()}
      {boardData && currentView === "insights" && renderInsights()}
      {boardData && currentView === "labels" && renderLabelsManager()}
      {boardData && currentView === "identities" && renderIdentitiesManager()}
    </div>
  );
};
