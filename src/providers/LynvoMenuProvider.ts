import * as vscode from "vscode";
import { t } from "../l10n";

interface MenuItem {
  label: string;
  command: string;
  tooltip: string;
  icon: string;
}

export class LynvoMenuProvider
  implements vscode.TreeDataProvider<vscode.TreeItem>
{
  private readonly _onDidChangeTreeData =
    new vscode.EventEmitter<vscode.TreeItem | undefined>();
  public readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  // `label` and `tooltip` hold the !English! l10n keys;
  // they are resolved with t() at render time,
  // in order to properly re-render after a runtime display language switch
  private readonly menuItems: MenuItem[] = [
    {
      label: "Open Board",
      command: "lynvo.openBoard",
      tooltip: "Open the main Kanban board",
      icon: "project",
    },
    {
      label: "Open Insights",
      command: "lynvo.openInsights",
      tooltip: "Show project metrics",
      icon: "graph",
    },
    {
      label: "Open Table",
      command: "lynvo.openTable",
      tooltip: "Open the table view of the tasks",
      icon: "split-vertical",
    },
    {
      label: "Open Map",
      command: "lynvo.openMap",
      tooltip: "Open the task map view (draggable nodes and relations)",
      icon: "map",
    },
    {
      label: "Open Calendar",
      command: "lynvo.openCalendar",
      tooltip: "Open the calendar view of the tasks",
      icon: "calendar",
    },
    {
      label: "Open Eisenhower",
      command: "lynvo.openEisenhower",
      tooltip: "Open the Eisenhower matrix view of the tasks (priorities)",
      icon: "layout",
    },
    {
      label: "Open Activity",
      command: "lynvo.openActivity",
      tooltip: "Show the previous activities of the team",
      icon: "history",
    },
    {
      label: "Open Conflicts",
      command: "lynvo.openConflicts",
      tooltip: "Show pending conflicts of synchronization",
      icon: "warning",
    },
    {
      label: "Manage Labels",
      command: "lynvo.openLabels",
      tooltip: "Manage the board's labels",
      icon: "tag",
    },
    {
      label: "New Task",
      command: "lynvo.quickCreateTask",
      tooltip: "Create a new quick task",
      icon: "add",
    },
    {
      label: "Promote TODO to Task",
      command: "lynvo.promoteTodo",
      tooltip: "Promote the selected comments marked with TODO/IDEA/FIXME as tasks. Select the whole TODO comment body to include it as an editable description.",
      icon: "code",
    },
    {
      label: "Sync Team Board",
      command: "lynvo.syncBoard",
      tooltip: "Synchronize Lynvo with the remote lynvo-sync branch",
      icon: "sync",
    },
    {
      label: "Manage Identities",
      command: "lynvo.openIdentities",
      tooltip: "Manage identities, assignees, and the identity that signs your changes",
      icon: "account",
    },
    {
      label: "Set Identity",
      command: "lynvo.setIdentity",
      tooltip: "Choose which identity signs your changes (createdBy / lastModifiedBy)",
      icon: "checklist",
    },
    {
      label: "Create Identity",
      command: "lynvo.createIdentity",
      tooltip: "Create a new identity (from GitHub or locally). Use 'Set Identity' to make it current.",
      icon: "add",
    },
    {
      label: "Install Agent Skills",
      command: "lynvo.installSkills",
      tooltip: "Install the Skill.MD file for coding agents (OpenCode, Claude Code, Cline, Cursor, or others)",
      icon: "robot",
    },
    {
      label: "Switch Language",
      command: "lynvo.setLanguage",
      tooltip: "Change the interface language",
      icon: "globe",
    },
    {
      label: "Show Settings",
      command: "lynvo.showSettings",
      tooltip: "Open the Lynvo settings in the VS Code settings panel",
      icon: "gear",
    },
  ];

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: vscode.TreeItem): Thenable<vscode.TreeItem[]> {
    if (element) {
      return Promise.resolve([]);
    }

    return Promise.resolve(
      this.menuItems.map((item) =>
        this.createMenuItem(item),
      ),
    );
  }

  /** Re-render the tree so labels/tooltips pick up the active language. */
  public refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  private createMenuItem({ label, command, tooltip, icon }: MenuItem): vscode.TreeItem {
    const localizedLabel = t(label);
    const item = new vscode.TreeItem(
      localizedLabel,
      vscode.TreeItemCollapsibleState.None,
    );
    item.command = { command, title: localizedLabel };
    item.tooltip = t(tooltip);
    item.iconPath = new vscode.ThemeIcon(icon);
    return item;
  }
}
