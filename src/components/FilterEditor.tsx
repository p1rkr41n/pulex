import * as React from "react";
import * as reltab from "reltab";
import { AppState } from "../AppState";
import { Button, Spinner, Intent } from "@blueprintjs/core";
import { FilterEditorRow } from "./FilterEditorRow";
import { KeyBadge } from "./KeyBadge";
import { TuiContextMenuShell, TuiContextMenuItem } from "./TuiContextMenuShell";
import { pushUndoToast } from "./BackgroundJobStack";
import {
  QUERY_BLOCK_DRAG_MIME,
  QUERY_BLOCK_POINTER_MOVE_EVENT,
  QUERY_BLOCK_POINTER_DROP_EVENT,
  QUERY_BLOCK_POINTER_CANCEL_EVENT,
  DraggedQueryBlockPayload,
  QueryBlockPointerDragDetail,
  FilterPreset,
  checkPresetSchemaCompatibility,
  combineRawSqlWithBlock,
  exportFilterPresetsJson,
  getActiveDraggedQueryBlock,
  getAllFilterPresets,
  importFilterPresetsJson,
  parseQueryBlockDragPayload,
  saveUserFilterPreset,
  setActiveDraggedQueryBlock,
  subscribeFilterPresets,
  suggestPresetNameFromSql,
} from "../utils/filterPresets";
import { registerZoneActions } from "../keyboardNav";
import { StateRef } from "oneref";
import { useState, useMemo, useCallback, useRef, useEffect } from "react";
import { FilterExp, SubExp, RawSqlRelExp, getDefaultDialect } from "reltab";
import { formatQueryError } from "../utils/formatQueryError";
import {
  formatArcSightSummary,
  formatFilterFieldLabel,
} from "../utils/filterSummary";

export interface FilterEditorApi {
  insertQueryBlock: (
    preset: FilterPreset,
    mode?: "append" | "replace",
    joinOp?: "AND" | "OR"
  ) => void;
  getCurrentSql: () => string;
}

export interface FilterEditorProps {
  appState: AppState;
  stateRef: StateRef<AppState>;
  schema: reltab.Schema;
  filterExp: reltab.FilterExp | null;
  initialDraftSql?: string;
  onDraftSqlChange?: (sql: string) => void;
  liveUpdate: boolean;
  requestRawSqlSignal?: number;
  registerEditorApi?: (api: FilterEditorApi | null) => void;
  onToggleLiveUpdate: (live: boolean) => void;
  onToggleMaximize?: () => void;
  onQueryChange: (fe: reltab.FilterExp) => void;
  onCancel: () => void;
  onApply: (fe: reltab.FilterExp) => void;
  onDone: () => void;
}

let nextNodeId = 1;
export const genNodeId = () => "fn-" + nextNodeId++;

export interface FilterRuleNode {
  id: string;
  type: "rule";
  relExp: reltab.RelExp | null;
}

export interface FilterGroupNode {
  id: string;
  type: "group";
  op: reltab.BoolOp;
  collapsed?: boolean;
  children: Array<FilterRuleNode | FilterGroupNode>;
}

export type FilterNode = FilterRuleNode | FilterGroupNode;

export const filterExpToTree = (fe: FilterExp | null): FilterGroupNode => {
  if (fe == null || !fe.opArgs || fe.opArgs.length === 0) {
    return {
      id: genNodeId(),
      type: "group",
      op: fe ? fe.op : "AND",
      children: [
        {
          id: genNodeId(),
          type: "rule",
          relExp: null,
        },
      ],
    };
  }

  const children: FilterNode[] = fe.opArgs.map((arg) => {
    if (arg && arg.expType === "FilterExp") {
      return filterExpToTree(arg);
    } else {
      return {
        id: genNodeId(),
        type: "rule",
        relExp: (arg as reltab.RelExp) || null,
      };
    }
  });

  return {
    id: genNodeId(),
    type: "group",
    op: fe.op,
    children:
      children.length > 0
        ? children
        : [
            {
              id: genNodeId(),
              type: "rule",
              relExp: null,
            },
          ],
  };
};

export const treeToFilterExp = (group: FilterGroupNode): FilterExp => {
  const opArgs: SubExp[] = [];
  for (const child of group.children) {
    if (child.type === "rule") {
      if (child.relExp != null) {
        opArgs.push(child.relExp);
      }
    } else if (child.type === "group") {
      const subFE = treeToFilterExp(child);
      if (subFE.opArgs && subFE.opArgs.length > 0) {
        opArgs.push(subFE);
      }
    }
  }
  return new FilterExp(group.op, opArgs);
};

// Check if potentialChildId is inside node's subtree
export function isDescendant(node: FilterNode, potentialChildId: string): boolean {
  if (node.id === potentialChildId) return true;
  if (node.type === "group") {
    for (const child of node.children) {
      if (isDescendant(child, potentialChildId)) return true;
    }
  }
  return false;
}

// Find parent group and index of child
export function findParentOfNode(
  group: FilterGroupNode,
  targetId: string
): { parentGroup: FilterGroupNode; index: number } | null {
  for (let i = 0; i < group.children.length; i++) {
    const child = group.children[i];
    if (child.id === targetId) {
      return { parentGroup: group, index: i };
    }
    if (child.type === "group") {
      const res = findParentOfNode(child, targetId);
      if (res) return res;
    }
  }
  return null;
}

// Remove node from tree by ID, returns [newGroup, removedNode]
export function removeNodeFromTree(
  group: FilterGroupNode,
  targetId: string
): { newGroup: FilterGroupNode; removedNode: FilterNode | null } {
  let removed: FilterNode | null = null;
  const newChildren: FilterNode[] = [];

  for (const child of group.children) {
    if (child.id === targetId) {
      removed = child;
      continue;
    }
    if (child.type === "group") {
      const res = removeNodeFromTree(child, targetId);
      newChildren.push(res.newGroup);
      if (res.removedNode) {
        removed = res.removedNode;
      }
    } else {
      newChildren.push(child);
    }
  }

  return {
    newGroup: {
      ...group,
      children: newChildren,
    },
    removedNode: removed,
  };
}

// Insert node into a specific group by groupId at index
export function insertNodeIntoGroup(
  group: FilterGroupNode,
  targetGroupId: string,
  targetIndex: number,
  nodeToInsert: FilterNode
): FilterGroupNode {
  if (group.id === targetGroupId) {
    const nextChildren = [...group.children];
    const idx = Math.max(0, Math.min(nextChildren.length, targetIndex));
    nextChildren.splice(idx, 0, nodeToInsert);
    return {
      ...group,
      collapsed: false,
      children: nextChildren,
    };
  }

  return {
    ...group,
    children: group.children.map((child) => {
      if (child.type === "group") {
        return insertNodeIntoGroup(
          child,
          targetGroupId,
          targetIndex,
          nodeToInsert
        );
      }
      return child;
    }),
  };
}

export type FilterDropTarget =
  | {
      kind: "node";
      targetId: string;
      targetGroupId: string;
      rawInsertIndex: number;
      position: "above" | "below";
    }
  | {
      kind: "group";
      targetGroupId: string;
      rawInsertIndex: number;
    };

/**
 * Adjusts a raw slot insertion index (computed before removal) when moving
 * a node within the same parent group so moving downward does not drift by +1.
 */
export function computeFilterDropTargetIndex(
  root: FilterGroupNode,
  sourceId: string,
  targetGroupId: string,
  rawInsertIndex: number
): number {
  const parentInfo = findParentOfNode(root, sourceId);
  if (parentInfo && parentInfo.parentGroup.id === targetGroupId) {
    return rawInsertIndex > parentInfo.index
      ? rawInsertIndex - 1
      : rawInsertIndex;
  }
  return rawInsertIndex;
}

/**
 * Moves a filter node to a pre-removal slot index inside targetGroupId,
 * compensating for same-parent index shifts and returning root unchanged on no-ops.
 */
export function moveNodeToDropSlot(
  root: FilterGroupNode,
  sourceId: string,
  targetGroupId: string,
  rawInsertIndex: number
): FilterGroupNode {
  if (sourceId === targetGroupId) return root;
  const sourceNode = findNodeInTree(root, sourceId);
  if (!sourceNode) return root;
  if (sourceNode.type === "group" && isDescendant(sourceNode, targetGroupId)) {
    return root;
  }
  const adjustedIdx = computeFilterDropTargetIndex(
    root,
    sourceId,
    targetGroupId,
    rawInsertIndex
  );
  const parentInfo = findParentOfNode(root, sourceId);
  if (
    parentInfo &&
    parentInfo.parentGroup.id === targetGroupId &&
    parentInfo.index === adjustedIdx
  ) {
    return root;
  }
  return moveNodeInTree(root, sourceId, targetGroupId, adjustedIdx);
}

// Move node from anywhere to target group at targetIndex
export function moveNodeInTree(
  root: FilterGroupNode,
  sourceId: string,
  targetGroupId: string,
  targetIndex: number
): FilterGroupNode {
  if (sourceId === targetGroupId) return root;

  const { newGroup: prunedRoot, removedNode } = removeNodeFromTree(
    root,
    sourceId
  );
  if (!removedNode) return root;

  // Prevent moving group into its own descendant
  if (removedNode.type === "group" && isDescendant(removedNode, targetGroupId)) {
    return root;
  }

  return insertNodeIntoGroup(
    prunedRoot,
    targetGroupId,
    targetIndex,
    removedNode
  );
}

// Move node sequentially through the tree (stepping into child groups, stepping out of groups)
export function moveNodeSequentially(
  root: FilterGroupNode,
  nodeId: string,
  direction: "up" | "down"
): FilterGroupNode {
  const parentInfo = findParentOfNode(root, nodeId);
  if (!parentInfo) return root;

  const { parentGroup, index } = parentInfo;

  if (direction === "down") {
    if (index < parentGroup.children.length - 1) {
      const nextSibling = parentGroup.children[index + 1];
      if (nextSibling.type === "group") {
        // Next sibling is a group -> Jump INTO group as first child
        return moveNodeInTree(root, nodeId, nextSibling.id, 0);
      } else {
        // Next sibling is a rule -> swap / move after it in same parent
        return moveNodeInTree(root, nodeId, parentGroup.id, index + 1);
      }
    } else {
      // At bottom of current group -> Jump OUT to grandparent after current parent group
      if (parentGroup.id === root.id) {
        // At bottom of root, nowhere to go
        return root;
      }
      const grandParentInfo = findParentOfNode(root, parentGroup.id);
      if (!grandParentInfo) return root;
      return moveNodeInTree(
        root,
        nodeId,
        grandParentInfo.parentGroup.id,
        grandParentInfo.index + 1
      );
    }
  } else {
    // direction === "up"
    if (index > 0) {
      const prevSibling = parentGroup.children[index - 1];
      if (prevSibling.type === "group") {
        // Prev sibling is a group -> Jump INTO group as last child
        return moveNodeInTree(
          root,
          nodeId,
          prevSibling.id,
          prevSibling.children.length
        );
      } else {
        // Prev sibling is a rule -> swap / move before it in same parent
        return moveNodeInTree(root, nodeId, parentGroup.id, index - 1);
      }
    } else {
      // At top of current group -> Jump OUT to grandparent before current parent group
      if (parentGroup.id === root.id) {
        // At top of root, nowhere to go
        return root;
      }
      const grandParentInfo = findParentOfNode(root, parentGroup.id);
      if (!grandParentInfo) return root;
      return moveNodeInTree(
        root,
        nodeId,
        grandParentInfo.parentGroup.id,
        grandParentInfo.index
      );
    }
  }
}

// Find a node anywhere in the tree
export function findNodeInTree(
  group: FilterGroupNode,
  targetId: string
): FilterNode | null {
  if (group.id === targetId) return group;
  for (const child of group.children) {
    if (child.id === targetId) return child;
    if (child.type === "group") {
      const found = findNodeInTree(child, targetId);
      if (found) return found;
    }
  }
  return null;
}

export function duplicateNodeInTree(
  root: FilterGroupNode,
  targetId: string
): { nextRoot: FilterGroupNode; duplicatedId: string | null } {
  const parentInfo = findParentOfNode(root, targetId);
  if (!parentInfo) return { nextRoot: root, duplicatedId: null };
  const original = parentInfo.parentGroup.children[parentInfo.index];
  const cloneWithFreshIds = (node: FilterNode): FilterNode => {
    if (node.type === "rule") {
      return {
        id: genNodeId(),
        type: "rule",
        relExp: node.relExp,
      };
    }
    return {
      id: genNodeId(),
      type: "group",
      op: node.op,
      collapsed: node.collapsed,
      children: node.children.map(cloneWithFreshIds),
    };
  };
  const copy = cloneWithFreshIds(original);
  return {
    nextRoot: insertNodeIntoGroup(
      root,
      parentInfo.parentGroup.id,
      parentInfo.index + 1,
      copy
    ),
    duplicatedId: copy.id,
  };
}

function getFirstRuleId(node: FilterNode): string | null {
  if (node.type === "rule") return node.id;
  for (const child of node.children) {
    const id = getFirstRuleId(child);
    if (id) return id;
  }
  return null;
}

function getLastRuleId(node: FilterNode): string | null {
  if (node.type === "rule") return node.id;
  for (let i = node.children.length - 1; i >= 0; i--) {
    const id = getLastRuleId(node.children[i]);
    if (id) return id;
  }
  return null;
}

function focusRuleLastActiveControl(ruleId: string): boolean {
  if (typeof document === "undefined") return false;
  const rowEl = document.querySelector(`[data-rule-id="${ruleId}"]`);
  if (!rowEl) return false;
  const inputs = Array.from(rowEl.querySelectorAll("input")) as HTMLInputElement[];
  for (let i = inputs.length - 1; i >= 0; i--) {
    const el = inputs[i];
    if (!el.disabled) {
      el.focus();
      return true;
    }
  }
  const sqlBtn = rowEl.querySelector(".filter-query-block-sql-btn") as HTMLElement | null;
  if (sqlBtn && typeof sqlBtn.focus === "function") {
    sqlBtn.focus();
    return true;
  }
  return false;
}

export function insertQueryBlockIntoTree(
  root: FilterGroupNode,
  targetGroupId: string,
  targetIndex: number,
  block: DraggedQueryBlockPayload
): { nextRoot: FilterGroupNode; insertedId: string } {
  const insertedId = genNodeId();
  const newRule: FilterRuleNode = {
    id: insertedId,
    type: "rule",
    relExp: new RawSqlRelExp(block.sql, block.name, block.id),
  };

  const isSingleEmptyPlaceholder =
    targetGroupId === root.id &&
    root.children.length === 1 &&
    root.children[0].type === "rule" &&
    root.children[0].relExp === null;

  if (isSingleEmptyPlaceholder) {
    return {
      nextRoot: {
        ...root,
        children: [newRule],
      },
      insertedId,
    };
  }

  return {
    nextRoot: insertNodeIntoGroup(root, targetGroupId, targetIndex, newRule),
    insertedId,
  };
}

function isQueryBlockDragEvent(e: React.DragEvent): boolean {
  if (getActiveDraggedQueryBlock() !== null) {
    return true;
  }
  const types = e.dataTransfer?.types;
  if (!types) return false;
  return Array.from(types).includes(QUERY_BLOCK_DRAG_MIME);
}

function extractQueryBlockFromDropEvent(
  e: React.DragEvent
): DraggedQueryBlockPayload | null {
  try {
    const raw = e.dataTransfer?.getData?.(QUERY_BLOCK_DRAG_MIME);
    const parsed = parseQueryBlockDragPayload(raw);
    if (parsed) {
      return parsed;
    }
  } catch {
    // ignore dataTransfer read restrictions
  }
  return getActiveDraggedQueryBlock();
}

interface FilterGroupEditorProps {
  appState: AppState;
  stateRef: StateRef<AppState>;
  schema: reltab.Schema;
  group: FilterGroupNode;
  depth: number;
  onUpdateGroup: (nextGroup: FilterGroupNode) => void;
  onDeleteGroup?: () => void;
  // Drag and drop & reordering
  onMoveNode: (sourceId: string, targetGroupId: string, targetIndex: number) => void;
  onDropQueryBlock: (
    block: DraggedQueryBlockPayload,
    targetGroupId: string,
    targetIndex: number
  ) => void;
  onMoveSibling: (nodeId: string, direction: "up" | "down") => void;
  onMoveOut: (nodeId: string) => void;
  draggedId: string | null;
  setDraggedId: (id: string | null) => void;
  pointerDropTarget?: FilterDropTarget | null;
  onStartNodeDrag?: (
    nodeId: string,
    e: React.MouseEvent,
    fromHandle: boolean
  ) => void;
  canMoveUpGroup?: boolean;
  canMoveDownGroup?: boolean;
  onMoveUpGroup?: () => void;
  onMoveDownGroup?: () => void;
  selectedId: string | null;
  onSelectNode: (id: string) => void;
  onCollapseRow?: () => void;
  onOpenContextMenu?: (nodeId: string, x: number, y: number) => void;
}

export const FilterGroupEditor: React.FunctionComponent<FilterGroupEditorProps> = ({
  appState,
  stateRef,
  schema,
  group,
  depth,
  onUpdateGroup,
  onDeleteGroup,
  onMoveNode,
  onDropQueryBlock,
  onMoveSibling,
  onMoveOut,
  draggedId,
  setDraggedId,
  pointerDropTarget,
  onStartNodeDrag,
  canMoveUpGroup,
  canMoveDownGroup,
  onMoveUpGroup,
  onMoveDownGroup,
  selectedId,
  onSelectNode,
  onCollapseRow,
  onOpenContextMenu,
}) => {
  const [dropTarget, setDropTarget] = useState<{
    targetId: string;
    position: "above" | "below";
  } | null>(null);
  const [isOverGroup, setIsOverGroup] = useState<boolean>(false);
  const addRuleBtnRef = useRef<HTMLButtonElement | null>(null);

  const nextBoolOp = (cur: reltab.BoolOp): reltab.BoolOp => {
    if (cur === "AND") return "OR";
    if (cur === "OR") return "NOT";
    return "AND";
  };

  const boolOpSymbol = (cur: reltab.BoolOp): string => {
    if (cur === "AND") return "&";
    if (cur === "OR") return "||";
    return "!";
  };

  const handleOpChange = (nextOp: reltab.BoolOp) => {
    onUpdateGroup({
      ...group,
      op: nextOp,
    });
  };

  const handleToggleCollapse = () => {
    onUpdateGroup({
      ...group,
      collapsed: !group.collapsed,
    });
  };

  const handleAddRule = () => {
    const newRule: FilterRuleNode = {
      id: genNodeId(),
      type: "rule",
      relExp: null,
    };
    onUpdateGroup({
      ...group,
      collapsed: false,
      children: group.children.concat(newRule),
    });
    onSelectNode(newRule.id);
  };

  const handleAddGroup = () => {
    const nextSubOp: reltab.BoolOp = group.op === "AND" ? "OR" : "AND";
    const firstRuleId = genNodeId();
    const newSubGroup: FilterGroupNode = {
      id: genNodeId(),
      type: "group",
      op: nextSubOp,
      collapsed: false,
      children: [
        {
          id: firstRuleId,
          type: "rule",
          relExp: null,
        },
      ],
    };
    onUpdateGroup({
      ...group,
      collapsed: false,
      children: group.children.concat(newSubGroup),
    });
    onSelectNode(firstRuleId);
  };

  const handleDeleteChild = (
    childId: string,
    opts?: { fromKeyboard?: boolean }
  ) => {
    if (opts?.fromKeyboard) {
      const idx = group.children.findIndex((c) => c.id === childId);
      let neighborRuleId: string | null = null;
      if (idx >= 0) {
        for (let i = idx - 1; i >= 0 && !neighborRuleId; i--) {
          neighborRuleId = getLastRuleId(group.children[i]);
        }
        for (let i = idx + 1; i < group.children.length && !neighborRuleId; i++) {
          neighborRuleId = getFirstRuleId(group.children[i]);
        }
      }
      onSelectNode(neighborRuleId || "");
      onUpdateGroup({
        ...group,
        children: group.children.filter((c) => c.id !== childId),
      });
      const schedule =
        typeof requestAnimationFrame === "function"
          ? requestAnimationFrame
          : (cb: () => void) => setTimeout(cb, 0);
      schedule(() => {
        if (neighborRuleId && focusRuleLastActiveControl(neighborRuleId)) {
          return;
        }
        addRuleBtnRef.current?.focus?.();
      });
      return;
    }
    if (selectedId === childId) {
      onSelectNode("");
    }
    onUpdateGroup({
      ...group,
      children: group.children.filter((c) => c.id !== childId),
    });
  };

  const handleUpdateChild = (childId: string, updated: FilterNode) => {
    onUpdateGroup({
      ...group,
      children: group.children.map((c) => (c.id === childId ? updated : c)),
    });
  };

  // Drag start for child rule or sub-group
  const handleDragStartChild = (e: React.DragEvent, childId: string) => {
    e.stopPropagation();
    e.dataTransfer.setData("application/toad-filter-node", childId);
    e.dataTransfer.effectAllowed = "move";
    setDraggedId(childId);
  };

  const handleDragEndChild = (e: React.DragEvent) => {
    e.stopPropagation();
    setDraggedId(null);
    setDropTarget(null);
    setIsOverGroup(false);
  };

  // Drag over child to determine above or below insertion
  const handleChildDragOver = (
    e: React.DragEvent,
    childId: string,
    childIndex: number
  ) => {
    const isQueryBlock = isQueryBlockDragEvent(e);
    const isInternalMove = Boolean(draggedId && draggedId !== childId);
    if (!isInternalMove && !isQueryBlock) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = isInternalMove ? "move" : "copy";
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const isTop = e.clientY < rect.top + rect.height / 2;
    setDropTarget({
      targetId: childId,
      position: isTop ? "above" : "below",
    });
  };

  const handleChildDragLeave = (e: React.DragEvent) => {
    e.stopPropagation();
    setDropTarget(null);
  };

  const handleChildDrop = (
    e: React.DragEvent,
    childId: string,
    childIndex: number
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    const isTop = e.clientY < rect.top + rect.height / 2;
    const targetIdx = isTop ? childIndex : childIndex + 1;
    const droppedBlock = extractQueryBlockFromDropEvent(e);

    if (droppedBlock) {
      onDropQueryBlock(droppedBlock, group.id, targetIdx);
      setActiveDraggedQueryBlock(null);
    } else if (draggedId && draggedId !== childId) {
      onMoveNode(draggedId, group.id, targetIdx);
    }
    setDraggedId(null);
    setDropTarget(null);
    setIsOverGroup(false);
  };

  // Drag over the group container itself (drag into this group)
  const handleContainerDragOver = (e: React.DragEvent) => {
    const isQueryBlock = isQueryBlockDragEvent(e);
    const isInternalMove = Boolean(
      draggedId && draggedId !== group.id && !isDescendant(group, draggedId)
    );
    if (!isInternalMove && !isQueryBlock) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = isInternalMove ? "move" : "copy";
    }
    setIsOverGroup(true);
  };

  const handleContainerDragLeave = (e: React.DragEvent) => {
    // Only leave if leaving to outside the group element
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setIsOverGroup(false);
    }
  };

  const handleContainerDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsOverGroup(false);
    const droppedBlock = extractQueryBlockFromDropEvent(e);
    if (droppedBlock) {
      onDropQueryBlock(droppedBlock, group.id, group.children.length);
      setActiveDraggedQueryBlock(null);
    } else if (
      draggedId &&
      draggedId !== group.id &&
      !isDescendant(group, draggedId)
    ) {
      // Append to this group
      onMoveNode(draggedId, group.id, group.children.length);
    }
    setDraggedId(null);
    setDropTarget(null);
  };

  const isRoot = depth === 0;
  const levelClass =
    depth === 0
      ? "filter-level-0"
      : depth === 1
      ? "filter-level-1"
      : depth === 2
      ? "filter-level-2"
      : "filter-level-deep";

  const isPointerGroupTarget =
    pointerDropTarget?.kind === "group" &&
    pointerDropTarget.targetGroupId === group.id;

  let groupContainerClasses =
    (isRoot ? "filter-editor-root-group " : "filter-editor-nested-group ") +
    levelClass;
  if (isOverGroup || isPointerGroupTarget) {
    groupContainerClasses += " group-drag-over";
  }
  if (!isRoot && draggedId === group.id) {
    groupContainerClasses += " is-dragging";
  }
  const nextCycleOp = nextBoolOp(group.op);

  return (
    <div
      className={groupContainerClasses}
      onDragOver={handleContainerDragOver}
      onDragLeave={handleContainerDragLeave}
      onDrop={handleContainerDrop}
      data-group-id={group.id}
      data-group-op={group.op}
    >
      <div
        className="filter-editor-group-header"
        data-group-header-id={group.id}
        onMouseDown={
          !isRoot
            ? (e) => onStartNodeDrag?.(group.id, e, false)
            : undefined
        }
        onContextMenu={(e) => {
          if (onOpenContextMenu) {
            e.preventDefault();
            e.stopPropagation();
            onOpenContextMenu(group.id, e.clientX, e.clientY);
          }
        }}
      >
        <div className="filter-editor-select-row">
          {!isRoot && (
            <div
              className="filter-drag-handle filter-group-drag-handle"
              onMouseDown={(e) => onStartNodeDrag?.(group.id, e, true)}
              onClick={(e) => e.stopPropagation()}
              title="Drag to reorder this group or move into another group"
            >
              <span className="bp4-icon bp4-icon-drag-handle-vertical" />
            </div>
          )}
          <button
            type="button"
            className="filter-arc-collapse-btn"
            aria-expanded={!group.collapsed}
            aria-label={group.collapsed ? "Expand group" : "Collapse group"}
            title={group.collapsed ? "Expand group" : "Collapse group"}
            onClick={(e) => {
              e.stopPropagation();
              handleToggleCollapse();
            }}
          >
            {group.collapsed ? "+" : "-"}
          </button>
          <button
            type="button"
            className="filter-arc-op-glyph"
            data-op={group.op}
            aria-label={`Logical operator ${group.op}, click to switch to ${nextCycleOp}`}
            title={`Switch ${group.op} to ${nextCycleOp} (AND / OR / NOT)`}
            onClick={(e) => {
              e.stopPropagation();
              handleOpChange(nextCycleOp);
            }}
          >
            <span className="filter-arc-op-icon" aria-hidden="true">
              {boolOpSymbol(group.op)}
            </span>
            <span className="filter-arc-op-text">{group.op}</span>
          </button>
          {group.collapsed && (
            <span className="filter-arc-collapsed-pill">
              {group.children.length}
            </span>
          )}
          <span className="filter-group-title-label">
            {isRoot ? "Match" : "Group"}
          </span>
        </div>

        <div className="filter-group-header-actions">
          <Button
            elementRef={addRuleBtnRef}
            className="bp4-minimal filter-btn-header-add"
            icon="add"
            small
            aria-label="Add condition"
            title={
              isRoot
                ? "Add condition to this group (a)"
                : "Add condition to this group"
            }
            onClick={handleAddRule}
          >
            {isRoot && <KeyBadge keys="a" group="transform" zone="filter" />}
          </Button>
          <Button
            className="bp4-minimal filter-btn-header-add"
            icon="folder-new"
            small
            aria-label="Add nested group"
            title="Add nested group"
            onClick={handleAddGroup}
          />
          {onOpenContextMenu && (
            <Button
              className="bp4-minimal filter-btn-more"
              icon="more"
              small
              aria-label="Group actions"
              title="Group actions (Right-click)"
              onClick={(e: any) => {
                e.stopPropagation();
                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                onOpenContextMenu(group.id, rect.left, rect.bottom + 4);
              }}
            />
          )}
          {!isRoot && onDeleteGroup && (
            <Button
              className="bp4-minimal filter-btn-delete"
              icon="cross"
              small
              intent="danger"
              aria-label="Delete group"
              title="Delete this group"
              onClick={onDeleteGroup}
            />
          )}
        </div>
      </div>

      {!group.collapsed && (
        <div className="filter-editor-group-children filter-arc-children">
          {group.children.length === 0 ? (
            <div className="filter-arc-branch">
              <div
                className={`filter-group-empty-dropzone${
                  isOverGroup || isPointerGroupTarget ? " drag-over" : ""
                }`}
                data-empty-group-id={group.id}
              >
                <span>
                  Drop conditions or saved blocks here, or click &ldquo;+&rdquo; above
                </span>
              </div>
            </div>
          ) : (
            group.children.map((child, index) => {
              const isPointerNodeTarget =
                pointerDropTarget?.kind === "node" &&
                pointerDropTarget.targetId === child.id;
              const isTargetAbove =
                Boolean(
                  dropTarget &&
                    dropTarget.targetId === child.id &&
                    dropTarget.position === "above"
                ) ||
                Boolean(
                  isPointerNodeTarget && pointerDropTarget?.position === "above"
                );
              const isTargetBelow =
                Boolean(
                  dropTarget &&
                    dropTarget.targetId === child.id &&
                    dropTarget.position === "below"
                ) ||
                Boolean(
                  isPointerNodeTarget && pointerDropTarget?.position === "below"
                );

              if (child.type === "rule") {
                return (
                  <div key={child.id} className="filter-arc-branch">
                    <FilterEditorRow
                      appState={appState}
                      stateRef={stateRef}
                      rowId={child.id}
                      schema={schema}
                      relExp={child.relExp as any}
                      onDeleteRow={(opts) => handleDeleteChild(child.id, opts)}
                      onUpdate={(re) =>
                        handleUpdateChild(child.id, {
                          ...child,
                          relExp: re,
                        })
                      }
                      isSelected={selectedId === child.id}
                      onSelectRow={() => onSelectNode(child.id)}
                      onCollapseRow={onCollapseRow}
                      onOpenContextMenu={
                        onOpenContextMenu
                          ? (x, y) => onOpenContextMenu(child.id, x, y)
                          : undefined
                      }
                      isDragging={draggedId === child.id}
                      dropPosition={
                        isTargetAbove ? "above" : isTargetBelow ? "below" : null
                      }
                      onStartPointerDrag={
                        onStartNodeDrag
                          ? (e, fromHandle) =>
                              onStartNodeDrag(child.id, e, fromHandle)
                          : undefined
                      }
                      onDragStart={(e) => handleDragStartChild(e, child.id)}
                      onDragEnd={handleDragEndChild}
                      onDragOver={(e) => handleChildDragOver(e, child.id, index)}
                      onDragLeave={handleChildDragLeave}
                      onDrop={(e) => handleChildDrop(e, child.id, index)}
                    />
                  </div>
                );
              } else {
                let childGroupWrapperClass = "filter-group-child-wrapper";
                if (isTargetAbove)
                  childGroupWrapperClass += " drop-target-above";
                if (isTargetBelow)
                  childGroupWrapperClass += " drop-target-below";

                return (
                  <div
                    key={child.id}
                    className={`filter-arc-branch ${childGroupWrapperClass}`}
                    onDragOver={(e) => handleChildDragOver(e, child.id, index)}
                    onDragLeave={handleChildDragLeave}
                    onDrop={(e) => handleChildDrop(e, child.id, index)}
                  >
                    <FilterGroupEditor
                      appState={appState}
                      stateRef={stateRef}
                      schema={schema}
                      group={child}
                      depth={depth + 1}
                      onUpdateGroup={(nextSub) =>
                        handleUpdateChild(child.id, nextSub)
                      }
                      onDeleteGroup={() => handleDeleteChild(child.id)}
                      onMoveNode={onMoveNode}
                      onDropQueryBlock={onDropQueryBlock}
                      onMoveSibling={onMoveSibling}
                      onMoveOut={onMoveOut}
                      draggedId={draggedId}
                      setDraggedId={setDraggedId}
                      pointerDropTarget={pointerDropTarget}
                      onStartNodeDrag={onStartNodeDrag}
                      canMoveUpGroup={index > 0}
                      canMoveDownGroup={index < group.children.length - 1}
                      onMoveUpGroup={() => onMoveSibling(child.id, "up")}
                      onMoveDownGroup={() => onMoveSibling(child.id, "down")}
                      selectedId={selectedId}
                      onSelectNode={onSelectNode}
                      onCollapseRow={onCollapseRow}
                      onOpenContextMenu={onOpenContextMenu}
                    />
                  </div>
                );
              }
            })
          )}
        </div>
      )}
    </div>
  );
};

const countIncompleteRules = (group: FilterGroupNode): number => {
  let count = 0;
  for (const child of group.children) {
    if (child.type === "rule") {
      if (child.relExp == null) {
        count++;
      }
    } else if (child.type === "group") {
      count += countIncompleteRules(child);
    }
  }
  return count;
};

function formatFilterLatency(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0.0ms";
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  return `${ms.toFixed(1)}ms`;
}

function formatNodeDragLabel(node: FilterNode, schema: reltab.Schema): string {
  if (node.type === "group") {
    const count = node.children.length;
    return `${node.op} Group (${count} ${count === 1 ? "item" : "items"})`;
  }
  const re = node.relExp as any;
  if (!re) {
    return "(empty condition)";
  }
  if (re.expType === "RawSqlRelExp") {
    const lbl = typeof re.label === "string" && re.label.trim() ? re.label.trim() : "SQL Block";
    return `MatchesFilter(${lbl})`;
  }
  const colName: string | null =
    re.lhs?.colName ?? re.arg?.colName ?? null;
  const opName = re.op ? reltab.opDisplayName(re.op) : "";
  let fieldStr = "(column)";
  if (colName) {
    const info = formatFilterFieldLabel(colName, schema);
    fieldStr = info.parentPath ? `${info.parentPath}.${info.label}` : info.label;
  }
  if (re.op && reltab.opIsUnary(re.op)) {
    return `${fieldStr} ${opName}`.trim();
  }
  const rawVal = re.rhs?.val;
  let valStr = "";
  if (Array.isArray(rawVal)) {
    valStr = `[${rawVal.map((v: any) => String(v)).join(", ")}]`;
  } else if (rawVal != null && String(rawVal) !== "") {
    valStr = String(rawVal);
  }
  return `${fieldStr} ${opName}${valStr ? ` ${valStr}` : ""}`.trim();
}

export type FilterApplyState = "idle" | "applying" | "applied";

export const FilterEditor: React.FunctionComponent<FilterEditorProps> = ({
  appState,
  stateRef,
  schema,
  filterExp,
  initialDraftSql,
  onDraftSqlChange,
  liveUpdate,
  requestRawSqlSignal,
  registerEditorApi,
  onToggleLiveUpdate,
  onToggleMaximize,
  onQueryChange,
  onCancel,
  onApply,
  onDone,
}) => {
  const [rootGroup, setRootGroup] = useState<FilterGroupNode>(() =>
    filterExpToTree(filterExp)
  );
  const rootGroupRef = useRef(rootGroup);
  rootGroupRef.current = rootGroup;
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    getFirstRuleId(rootGroup)
  );
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [pointerDropTarget, setPointerDropTarget] =
    useState<FilterDropTarget | null>(null);
  const [dragGhost, setDragGhost] = useState<{
    label: string;
    kind: "rule" | "group" | "block";
    x: number;
    y: number;
  } | null>(null);
  const scrollPaneRef = useRef<HTMLDivElement | null>(null);
  const rawSqlPaneRef = useRef<HTMLDivElement | null>(null);
  const suppressRowClickRef = useRef<boolean>(false);
  const pointerDragCleanupRef = useRef<(() => void) | null>(null);
  const autoScrollRafRef = useRef<number | null>(null);
  const [applyState, setApplyState] = useState<FilterApplyState>("idle");
  const isWaitingForQueryRef = useRef<boolean>(false);
  const appliedSqlRef = useRef<string | null>(null);
  const [queryError, setQueryError] = useState<string | null>(
    () => appState.viewState?.queryError || null
  );
  const [errorDetailsOpen, setErrorDetailsOpen] = useState<boolean>(false);
  const [viewMode, setViewMode] = useState<"tree" | "raw" | "summary">(() =>
    initialDraftSql && initialDraftSql.trim().length > 0 ? "raw" : "tree"
  );
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  const [rootScopeCollapsed, setRootScopeCollapsed] = useState<boolean>(false);
  const [nodeContextMenu, setNodeContextMenu] = useState<{
    x: number;
    y: number;
    nodeId: string;
  } | null>(null);
  const [summaryCopyNotice, setSummaryCopyNotice] = useState<"summary" | "sql" | null>(
    null
  );
  const [rawSqlText, setRawSqlText] = useState<string>(
    () => initialDraftSql ?? ""
  );
  const rawSqlTextRef = useRef(rawSqlText);
  rawSqlTextRef.current = rawSqlText;
  const onDraftSqlChangeRef = useRef(onDraftSqlChange);
  onDraftSqlChangeRef.current = onDraftSqlChange;
  const rawSqlTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const queryStartRef = useRef<number>(performance.now());
  const [latency, setLatency] = useState<number>(1.2);
  const liveUpdateRef = useRef(liveUpdate);
  liveUpdateRef.current = liveUpdate;
  const [presetsMenuOpen, setPresetsMenuOpen] = useState<boolean>(false);
  const [presetsMenuPos, setPresetsMenuPos] = useState<{ x: number; y: number }>({
    x: 16,
    y: 240,
  });
  const [presetsVersion, setPresetsVersion] = useState<number>(0);
  const presetsBtnRef = useRef<HTMLButtonElement | null>(null);
  const [savePresetOpen, setSavePresetOpen] = useState<boolean>(false);
  const [savePresetName, setSavePresetName] = useState<string>("");
  const [presetImportText, setPresetImportText] = useState<string>("");
  const [importPresetOpen, setImportPresetOpen] = useState<boolean>(false);
  const [presetFeedback, setPresetFeedback] = useState<string | null>(null);
  const [syntaxHelpOpen, setSyntaxHelpOpen] = useState<boolean>(false);
  const [hasAttemptedApply, setHasAttemptedApply] = useState<boolean>(false);
  const [isTreeDragOver, setIsTreeDragOver] = useState<boolean>(false);
  const [isRawDragOver, setIsRawDragOver] = useState<boolean>(false);
  const [lastClearedFilter, setLastClearedFilter] = useState<{
    rootGroup: FilterGroupNode;
    rawSqlText: string;
    viewMode: "tree" | "raw" | "summary";
    filterExp: FilterExp;
    wasApplied: boolean;
  } | null>(null);
  const lastClearedFilterRef = useRef(lastClearedFilter);
  lastClearedFilterRef.current = lastClearedFilter;

  const queryView = appState.viewState?.queryView;
  const lastQueryViewRef = useRef(queryView);
  const hasPendingQueryTimingRef = useRef<boolean>(false);
  const markQueryStart = useCallback(() => {
    queryStartRef.current = performance.now();
    hasPendingQueryTimingRef.current = true;
  }, []);

  useEffect(() => {
    try {
      const sql = (filterExp || new FilterExp()).toSqlWhere(
        getDefaultDialect(),
        schema
      );
      appliedSqlRef.current = sql && sql.trim().length > 0 ? sql.trim() : null;
    } catch {
      appliedSqlRef.current = null;
    }
  }, []);

  const viewQueryError = appState.viewState?.queryError ?? null;
  const prevViewQueryErrorRef = useRef<string | null>(viewQueryError);
  useEffect(() => {
    if (viewQueryError) {
      setQueryError(viewQueryError);
      setErrorDetailsOpen(false);
    } else if (prevViewQueryErrorRef.current) {
      setQueryError(null);
      setErrorDetailsOpen(false);
    }
    prevViewQueryErrorRef.current = viewQueryError;
  }, [viewQueryError]);



  // Clear selection only if selected node was removed from the tree
  useEffect(() => {
    if (selectedId) {
      const found = findNodeInTree(rootGroup, selectedId);
      if (!found) {
        setSelectedId(null);
      }
    }
  }, [rootGroup, selectedId]);

  // Listen for query errors dispatched from PivotRequester or reltab
  useEffect(() => {
    const handleError = (e: any) => {
      const msg = e?.detail?.message || "DuckDB query error";
      isWaitingForQueryRef.current = false;
      setApplyState("idle");
      setQueryError(msg);
      setErrorDetailsOpen(false);
    };
    window.addEventListener("toad-query-error", handleError);
    window.addEventListener("tad-query-error", handleError);
    return () => {
      window.removeEventListener("toad-query-error", handleError);
      window.removeEventListener("tad-query-error", handleError);
    };
  }, []);

  // Synchronize rootGroup whenever filterExp changes from outside (e.g. Add Rule from Event Details or cell context menu)
  const isFirstFilterSyncRef = useRef<boolean>(true);
  const prevSyncedIncomingSqlRef = useRef<string | null>(null);
  useEffect(() => {
    try {
      const currentSql = treeToFilterExp(rootGroupRef.current).toSqlWhere(
        getDefaultDialect(),
        schema
      );
      const incomingSql = (filterExp || new FilterExp()).toSqlWhere(
        getDefaultDialect(),
        schema
      );
      if (currentSql !== incomingSql) {
        markQueryStart();
        const nextTree = filterExpToTree(filterExp);
        rootGroupRef.current = nextTree;
        setRootGroup(nextTree);
      }
      if (isFirstFilterSyncRef.current) {
        isFirstFilterSyncRef.current = false;
        prevSyncedIncomingSqlRef.current = incomingSql;
      } else if (prevSyncedIncomingSqlRef.current !== incomingSql) {
        prevSyncedIncomingSqlRef.current = incomingSql;
        const trimmedIncoming = (incomingSql || "").trim();
        if (
          viewModeRef.current === "raw" &&
          rawSqlTextRef.current.trim() !== trimmedIncoming
        ) {
          setRawSqlText(trimmedIncoming);
          onDraftSqlChangeRef.current?.(trimmedIncoming);
        } else if (
          trimmedIncoming === "" &&
          rawSqlTextRef.current.trim() !== ""
        ) {
          setRawSqlText("");
          onDraftSqlChangeRef.current?.("");
        }
      }
    } catch (err) {
      console.warn("FilterEditor: failed to compare or sync filterExp:", err);
      markQueryStart();
      const nextTree = filterExpToTree(filterExp);
      rootGroupRef.current = nextTree;
      setRootGroup(nextTree);
    }
  }, [filterExp, schema, markQueryStart]);

  const currentFE = useMemo(() => treeToFilterExp(rootGroup), [rootGroup]);
  const incompleteCount = useMemo(() => countIncompleteRules(rootGroup), [rootGroup]);
  const isPristineEmptyRule =
    rootGroup.children.length === 1 &&
    rootGroup.children[0].type === "rule" &&
    rootGroup.children[0].relExp === null;
  const showIncompleteWarning =
    incompleteCount > 0 &&
    viewMode === "tree" &&
    (!isPristineEmptyRule || hasAttemptedApply);

  const previewSql = useMemo(() => {
    try {
      const sql = currentFE.toSqlWhere(getDefaultDialect(), schema);
      return sql && sql.trim().length > 0 ? sql : null;
    } catch (err) {
      return null;
    }
  }, [currentFE, schema]);

  const displaySql = useMemo(() => {
    if (viewMode === "raw") {
      return rawSqlText.trim().length > 0 ? rawSqlText.trim() : null;
    }
    return previewSql;
  }, [viewMode, rawSqlText, previewSql]);
  const displaySqlRef = useRef(displaySql);
  displaySqlRef.current = displaySql;

  useEffect(() => {
    if (!queryView) return;
    const queryViewChanged = queryView !== lastQueryViewRef.current;
    lastQueryViewRef.current = queryView;
    if (!queryViewChanged) return;

    if (hasPendingQueryTimingRef.current) {
      hasPendingQueryTimingRef.current = false;
      const elapsed = Math.max(
        0.4,
        Number((performance.now() - queryStartRef.current).toFixed(1))
      );
      setLatency(elapsed);
    }

    // ONLY WHEN DUCKDB QUERY COMPLETES AND WE WERE WAITING FOR IT:
    if (!appState.viewState?.queryError) {
      setQueryError(null);
      setErrorDetailsOpen(false);
    }
    if (isWaitingForQueryRef.current) {
      isWaitingForQueryRef.current = false;
      appliedSqlRef.current = displaySqlRef.current;
      setApplyState("applied");
      const timer = setTimeout(() => {
        setApplyState("idle");
      }, 1800);
      return () => clearTimeout(timer);
    }
  }, [queryView]);

  const handleApply = useCallback(() => {
    setHasAttemptedApply(true);
    setQueryError(null);
    setErrorDetailsOpen(false);
    const targetSql = displaySql;
    let committedSql: string | null = appliedSqlRef.current;
    if (appState.viewState?.viewParams) {
      try {
        const rawCommitted = (
          appState.viewState.viewParams.filterExp || new FilterExp()
        ).toSqlWhere(getDefaultDialect(), schema);
        committedSql =
          rawCommitted && rawCommitted.trim().length > 0
            ? rawCommitted.trim()
            : null;
      } catch {
        committedSql = appliedSqlRef.current;
      }
    }
    const hasActiveQueryError = Boolean(
      appState.viewState?.queryError || queryError
    );
    // Fast-path: If this filter is already applied, has no active error, and no query is currently running
    if (
      !hasActiveQueryError &&
      committedSql === targetSql &&
      !appState.viewState?.loadingTimer?.running
    ) {
      setApplyState("applied");
      const timer = setTimeout(() => {
        setApplyState("idle");
      }, 1800);
      return;
    }

    markQueryStart();
    isWaitingForQueryRef.current = true;
    setApplyState("applying");

    if (viewMode === "raw") {
      const trimmed = rawSqlText.trim();
      const rawFE = trimmed
        ? new FilterExp("AND", [new RawSqlRelExp(trimmed)])
        : new FilterExp();
      onApply(rawFE);
    } else {
      onApply(currentFE);
    }
  }, [viewMode, rawSqlText, currentFE, displaySql, onApply, appState.viewState, markQueryStart, queryError, schema]);

  const applyRootGroupMutation = useCallback(
    (nextRoot: FilterGroupNode) => {
      rootGroupRef.current = nextRoot;
      setRootGroup(nextRoot);
      if (countIncompleteRules(nextRoot) === 0) {
        setHasAttemptedApply(false);
      }
      const nextFE = treeToFilterExp(nextRoot);
      if (liveUpdateRef.current) {
        markQueryStart();
      }
      onQueryChange(nextFE);
    },
    [onQueryChange, markQueryStart]
  );

  // Synchronize query: Every action on rootGroup immediately notifies onQueryChange
  const handleUpdateRoot = (nextRoot: FilterGroupNode) => {
    applyRootGroupMutation(nextRoot);
  };

  // Move node anywhere in the tree (drag & drop)
  const handleMoveNode = useCallback(
    (sourceId: string, targetGroupId: string, targetIndex: number) => {
      const next = moveNodeToDropSlot(
        rootGroupRef.current,
        sourceId,
        targetGroupId,
        targetIndex
      );
      if (next !== rootGroupRef.current) {
        applyRootGroupMutation(next);
      }
    },
    [applyRootGroupMutation]
  );

  // Drop or insert a saved query block at a specific group index
  const handleDropQueryBlock = useCallback(
    (
      block: DraggedQueryBlockPayload,
      targetGroupId: string,
      targetIndex: number
    ) => {
      const res = insertQueryBlockIntoTree(
        rootGroupRef.current,
        targetGroupId,
        targetIndex,
        block
      );
      applyRootGroupMutation(res.nextRoot);
      if (res.insertedId) {
        setSelectedId(res.insertedId);
      }
      setViewMode("tree");
    },
    [applyRootGroupMutation]
  );

  useEffect(() => {
    return () => {
      pointerDragCleanupRef.current?.();
    };
  }, []);

  const schemaRef = useRef(schema);
  schemaRef.current = schema;
  const handleMoveNodeRef = useRef(handleMoveNode);
  handleMoveNodeRef.current = handleMoveNode;
  const handleDropQueryBlockRef = useRef(handleDropQueryBlock);
  handleDropQueryBlockRef.current = handleDropQueryBlock;

  const isValidDropCandidate = useCallback(
    (sourceId: string | null, candidate: FilterDropTarget): boolean => {
      const root = rootGroupRef.current;
      if (!sourceId) return true;
      if (sourceId === candidate.targetGroupId) return false;
      if (candidate.kind === "node" && sourceId === candidate.targetId) {
        return false;
      }
      const sourceNode = findNodeInTree(root, sourceId);
      if (!sourceNode) return false;
      if (
        sourceNode.type === "group" &&
        isDescendant(sourceNode, candidate.targetGroupId)
      ) {
        return false;
      }
      const parentInfo = findParentOfNode(root, sourceId);
      if (
        parentInfo &&
        parentInfo.parentGroup.id === candidate.targetGroupId
      ) {
        const adjustedIdx = computeFilterDropTargetIndex(
          root,
          sourceId,
          candidate.targetGroupId,
          candidate.rawInsertIndex
        );
        if (adjustedIdx === parentInfo.index) {
          return false;
        }
      }
      return true;
    },
    []
  );

  const resolveDropTargetAtPoint = useCallback(
    (
      clientX: number,
      clientY: number,
      sourceId: string | null,
      requireInsidePane: boolean
    ): FilterDropTarget | null => {
      const pane = scrollPaneRef.current;
      if (!pane || typeof pane.getBoundingClientRect !== "function") {
        return null;
      }
      const paneRect = pane.getBoundingClientRect();
      if (
        requireInsidePane &&
        paneRect &&
        paneRect.width > 0 &&
        paneRect.height > 0
      ) {
        if (
          clientX < paneRect.left ||
          clientX > paneRect.right ||
          clientY < paneRect.top ||
          clientY > paneRect.bottom
        ) {
          return null;
        }
      }

      const root = rootGroupRef.current;

      // 1. Check empty nested/root group dropzones (deepest first)
      const emptyEls = Array.from(
        pane.querySelectorAll("[data-empty-group-id]")
      ) as HTMLElement[];
      for (let i = emptyEls.length - 1; i >= 0; i--) {
        const el = emptyEls[i];
        const rect = el.getBoundingClientRect?.();
        if (!rect || rect.height <= 0) continue;
        if (clientY >= rect.top && clientY <= rect.bottom) {
          const emptyGroupId = el.getAttribute("data-empty-group-id");
          if (emptyGroupId) {
            const candidate: FilterDropTarget = {
              kind: "group",
              targetGroupId: emptyGroupId,
              rawInsertIndex: 0,
            };
            if (isValidDropCandidate(sourceId, candidate)) {
              return candidate;
            }
          }
        }
      }

      // 2. Check group headers (supports dropping above a nested group or into a group)
      const headerEls = Array.from(
        pane.querySelectorAll("[data-group-header-id]")
      ) as HTMLElement[];
      for (let i = headerEls.length - 1; i >= 0; i--) {
        const el = headerEls[i];
        const rect = el.getBoundingClientRect?.();
        if (!rect || rect.height <= 0) continue;
        if (clientY >= rect.top && clientY <= rect.bottom) {
          const groupId = el.getAttribute("data-group-header-id");
          if (!groupId) continue;
          const targetNode = findNodeInTree(root, groupId);
          if (!targetNode || targetNode.type !== "group") continue;
          if (groupId !== root.id) {
            const parentInfo = findParentOfNode(root, groupId);
            if (
              parentInfo &&
              clientY < rect.top + Math.max(4, rect.height * 0.25)
            ) {
              const aboveCandidate: FilterDropTarget = {
                kind: "node",
                targetId: groupId,
                targetGroupId: parentInfo.parentGroup.id,
                rawInsertIndex: parentInfo.index,
                position: "above",
              };
              if (isValidDropCandidate(sourceId, aboveCandidate)) {
                return aboveCandidate;
              }
            }
            const intoCandidate: FilterDropTarget = {
              kind: "group",
              targetGroupId: groupId,
              rawInsertIndex: targetNode.children.length,
            };
            if (isValidDropCandidate(sourceId, intoCandidate)) {
              return intoCandidate;
            }
          } else {
            const topCandidate: FilterDropTarget = {
              kind: "group",
              targetGroupId: root.id,
              rawInsertIndex: 0,
            };
            if (isValidDropCandidate(sourceId, topCandidate)) {
              return topCandidate;
            }
          }
        }
      }

      // 3. Check rule rows (above/below midpoint)
      const ruleEls = Array.from(
        pane.querySelectorAll("[data-rule-id]")
      ) as HTMLElement[];
      for (let i = 0; i < ruleEls.length; i++) {
        const el = ruleEls[i];
        const rect = el.getBoundingClientRect?.();
        if (!rect || rect.height <= 0) continue;
        if (clientY >= rect.top && clientY <= rect.bottom) {
          const ruleId = el.getAttribute("data-rule-id");
          if (!ruleId) continue;
          const parentInfo = findParentOfNode(root, ruleId);
          if (!parentInfo) continue;
          const isTop = clientY < rect.top + rect.height / 2;
          const candidate: FilterDropTarget = {
            kind: "node",
            targetId: ruleId,
            targetGroupId: parentInfo.parentGroup.id,
            rawInsertIndex: isTop ? parentInfo.index : parentInfo.index + 1,
            position: isTop ? "above" : "below",
          };
          if (isValidDropCandidate(sourceId, candidate)) {
            return candidate;
          }
          // If cursor is on the dragged row itself or yielded a no-op, don't fall through to group
          return null;
        }
      }

      // 4. Check enclosing group boxes (smallest enclosing group wins)
      const groupEls = Array.from(
        pane.querySelectorAll("[data-group-id]")
      ) as HTMLElement[];
      const matchingGroups: Array<{
        groupId: string;
        height: number;
      }> = [];
      for (const el of groupEls) {
        const rect = el.getBoundingClientRect?.();
        if (!rect || rect.height <= 0) continue;
        if (clientY >= rect.top && clientY <= rect.bottom) {
          const groupId = el.getAttribute("data-group-id");
          if (groupId) {
            matchingGroups.push({ groupId, height: rect.height });
          }
        }
      }
      matchingGroups.sort((a, b) => a.height - b.height);
      for (const item of matchingGroups) {
        const groupNode = findNodeInTree(root, item.groupId);
        if (!groupNode || groupNode.type !== "group") continue;
        const candidate: FilterDropTarget = {
          kind: "group",
          targetGroupId: item.groupId,
          rawInsertIndex: groupNode.children.length,
        };
        if (isValidDropCandidate(sourceId, candidate)) {
          return candidate;
        }
      }

      // 5. Fallback for cursor slightly between/above/below rows during internal drag
      if (sourceId != null && ruleEls.length > 0) {
        const mounted: Array<{
          ruleId: string;
          rect: DOMRect;
        }> = [];
        for (const el of ruleEls) {
          const ruleId = el.getAttribute("data-rule-id");
          const rect = el.getBoundingClientRect?.();
          if (ruleId && rect && rect.height > 0) {
            mounted.push({ ruleId, rect });
          }
        }
        mounted.sort((a, b) => a.rect.top - b.rect.top);
        if (mounted.length > 0) {
          let picked = mounted[0];
          let isTop = clientY < mounted[0].rect.top;
          if (clientY > mounted[mounted.length - 1].rect.bottom) {
            picked = mounted[mounted.length - 1];
            isTop = false;
          } else if (clientY >= mounted[0].rect.top) {
            let bestDist = Infinity;
            for (const entry of mounted) {
              const midY = entry.rect.top + entry.rect.height / 2;
              const dist = Math.abs(clientY - midY);
              if (dist < bestDist) {
                bestDist = dist;
                picked = entry;
                isTop = clientY < midY;
              }
            }
          }
          const parentInfo = findParentOfNode(root, picked.ruleId);
          if (parentInfo) {
            const candidate: FilterDropTarget = {
              kind: "node",
              targetId: picked.ruleId,
              targetGroupId: parentInfo.parentGroup.id,
              rawInsertIndex: isTop
                ? parentInfo.index
                : parentInfo.index + 1,
              position: isTop ? "above" : "below",
            };
            if (isValidDropCandidate(sourceId, candidate)) {
              return candidate;
            }
          }
        }
      }

      if (sourceId === null) {
        return {
          kind: "group",
          targetGroupId: root.id,
          rawInsertIndex: root.children.length,
        };
      }
      return null;
    },
    [isValidDropCandidate]
  );

  const startNodePointerDrag = useCallback(
    (nodeId: string, e: React.MouseEvent, fromHandle: boolean) => {
      if (e.button !== 0) return;
      if (!fromHandle) {
        const target = e.target as HTMLElement | null;
        if (
          target?.closest?.(
            "input, button, select, textarea, a, .filter-drag-handle, .filter-arc-collapse-btn, .filter-arc-op-glyph, .filter-vc-done-btn, .filter-row-actions, .filter-group-header-actions, .filter-query-block-sql-btn"
          )
        ) {
          return;
        }
      }

      const sourceNode = findNodeInTree(rootGroupRef.current, nodeId);
      if (!sourceNode) return;

      pointerDragCleanupRef.current?.();

      if (fromHandle) {
        e.preventDefault();
        e.stopPropagation();
      }

      const ghostKind: "rule" | "group" =
        sourceNode.type === "group" ? "group" : "rule";
      const ghostLabel = formatNodeDragLabel(sourceNode, schemaRef.current);
      const startX = e.clientX ?? 0;
      const startY = e.clientY ?? 0;
      const thresholdPx = fromHandle ? 2 : 5;
      let dragStarted = false;
      let lastClientX = startX;
      let lastClientY = startY;
      let currentTarget: FilterDropTarget | null = null;
      let cleanedUp = false;

      const stopAutoScroll = () => {
        if (
          autoScrollRafRef.current !== null &&
          typeof cancelAnimationFrame === "function"
        ) {
          cancelAnimationFrame(autoScrollRafRef.current);
        }
        autoScrollRafRef.current = null;
      };

      const stepAutoScroll = () => {
        if (cleanedUp || !dragStarted) {
          autoScrollRafRef.current = null;
          return;
        }
        const paneEl = scrollPaneRef.current;
        if (paneEl && typeof paneEl.getBoundingClientRect === "function") {
          const paneRect = paneEl.getBoundingClientRect();
          if (paneRect && paneRect.height > 0) {
            const edgeThreshold = 26;
            let delta = 0;
            if (lastClientY < paneRect.top + edgeThreshold) {
              delta = -6;
            } else if (lastClientY > paneRect.bottom - edgeThreshold) {
              delta = 6;
            }
            if (delta !== 0) {
              const prevTop = paneEl.scrollTop || 0;
              paneEl.scrollTop = Math.max(0, prevTop + delta);
              currentTarget = resolveDropTargetAtPoint(
                lastClientX,
                lastClientY,
                nodeId,
                false
              );
              setPointerDropTarget(currentTarget);
            }
          }
        }
        if (typeof requestAnimationFrame === "function") {
          autoScrollRafRef.current = requestAnimationFrame(stepAutoScroll);
        }
      };

      const cleanup = () => {
        if (cleanedUp) return;
        cleanedUp = true;
        stopAutoScroll();
        if (typeof window !== "undefined") {
          window.removeEventListener("mousemove", onMouseMove);
          window.removeEventListener("mouseup", onMouseUp);
          window.removeEventListener("keydown", onKeyDown, true);
          window.removeEventListener("blur", onWindowBlur);
        }
        setDraggedId(null);
        setPointerDropTarget(null);
        setDragGhost(null);
        pointerDragCleanupRef.current = null;
      };

      const onMouseMove = (moveEv: MouseEvent) => {
        const clientX = moveEv.clientX ?? lastClientX;
        const clientY = moveEv.clientY ?? lastClientY;
        lastClientX = clientX;
        lastClientY = clientY;

        if (!dragStarted) {
          if (
            Math.abs(clientY - startY) < thresholdPx &&
            Math.abs(clientX - startX) < thresholdPx
          ) {
            return;
          }
          dragStarted = true;
          suppressRowClickRef.current = true;
          setDraggedId(nodeId);
          if (
            typeof autoScrollRafRef.current !== "number" &&
            typeof requestAnimationFrame === "function"
          ) {
            autoScrollRafRef.current = requestAnimationFrame(stepAutoScroll);
          }
        }

        if (typeof moveEv.preventDefault === "function") {
          moveEv.preventDefault();
        }
        setDragGhost({
          label: ghostLabel,
          kind: ghostKind,
          x: clientX,
          y: clientY,
        });
        currentTarget = resolveDropTargetAtPoint(
          clientX,
          clientY,
          nodeId,
          false
        );
        setPointerDropTarget(currentTarget);
      };

      const onKeyDown = (keyEv: KeyboardEvent) => {
        if (keyEv.key === "Escape") {
          if (dragStarted) {
            keyEv.preventDefault?.();
            keyEv.stopPropagation?.();
            (keyEv as any).stopImmediatePropagation?.();
          }
          cleanup();
          if (dragStarted) {
            setTimeout(() => {
              suppressRowClickRef.current = false;
            }, 0);
          }
        }
      };

      const onWindowBlur = () => {
        cleanup();
        suppressRowClickRef.current = false;
      };

      const onMouseUp = () => {
        const didDrag = dragStarted;
        const finalTarget = currentTarget;
        cleanup();
        if (didDrag && finalTarget) {
          handleMoveNodeRef.current(
            nodeId,
            finalTarget.targetGroupId,
            finalTarget.rawInsertIndex
          );
        }
        if (didDrag) {
          setTimeout(() => {
            suppressRowClickRef.current = false;
          }, 0);
        }
      };

      if (typeof window !== "undefined") {
        window.addEventListener("mousemove", onMouseMove);
        window.addEventListener("mouseup", onMouseUp);
        window.addEventListener("keydown", onKeyDown, true);
        window.addEventListener("blur", onWindowBlur);
        pointerDragCleanupRef.current = cleanup;
      }
    },
    [resolveDropTargetAtPoint]
  );

  const handleSelectNode = useCallback((id: string) => {
    if (suppressRowClickRef.current) {
      suppressRowClickRef.current = false;
      return;
    }
    setSelectedId(id);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleBlockMove = (ev: Event) => {
      const detail = (ev as CustomEvent<QueryBlockPointerDragDetail>).detail;
      if (!detail || !detail.block) return;
      const { clientX, clientY } = detail;

      if (viewModeRef.current === "raw") {
        const rawPane = rawSqlPaneRef.current;
        const rect = rawPane?.getBoundingClientRect?.();
        const inside = Boolean(
          rect &&
            rect.width > 0 &&
            rect.height > 0 &&
            clientX >= rect.left &&
            clientX <= rect.right &&
            clientY >= rect.top &&
            clientY <= rect.bottom
        );
        setIsRawDragOver(inside);
        setIsTreeDragOver(false);
        setPointerDropTarget(null);
        return;
      }

      if (viewModeRef.current === "tree") {
        const target = resolveDropTargetAtPoint(clientX, clientY, null, true);
        setIsRawDragOver(false);
        setIsTreeDragOver(Boolean(target));
        setPointerDropTarget(target);
      }
    };

    const handleBlockDrop = (ev: Event) => {
      const detail = (ev as CustomEvent<QueryBlockPointerDragDetail>).detail;
      setIsTreeDragOver(false);
      setIsRawDragOver(false);
      setPointerDropTarget(null);
      if (!detail || !detail.block) return;
      const { block, clientX, clientY } = detail;

      if (viewModeRef.current === "raw") {
        const rawPane = rawSqlPaneRef.current;
        const rect = rawPane?.getBoundingClientRect?.();
        const inside = Boolean(
          rect &&
            rect.width > 0 &&
            rect.height > 0 &&
            clientX >= rect.left &&
            clientX <= rect.right &&
            clientY >= rect.top &&
            clientY <= rect.bottom
        );
        if (!inside) return;
        const combined = combineRawSqlWithBlock(
          rawSqlTextRef.current,
          block.sql,
          "AND"
        );
        setRawSqlText(combined);
        onDraftSqlChangeRef.current?.(combined);
        if (liveUpdateRef.current) {
          markQueryStart();
        }
        onQueryChange(new FilterExp("AND", [new RawSqlRelExp(combined)]));
        setActiveDraggedQueryBlock(null);
        return;
      }

      if (viewModeRef.current === "tree") {
        const target = resolveDropTargetAtPoint(clientX, clientY, null, true);
        if (!target) return;
        handleDropQueryBlockRef.current(
          block,
          target.targetGroupId,
          target.rawInsertIndex
        );
        setActiveDraggedQueryBlock(null);
      }
    };

    const handleBlockCancel = () => {
      setIsTreeDragOver(false);
      setIsRawDragOver(false);
      setPointerDropTarget(null);
    };

    window.addEventListener(QUERY_BLOCK_POINTER_MOVE_EVENT, handleBlockMove);
    window.addEventListener(QUERY_BLOCK_POINTER_DROP_EVENT, handleBlockDrop);
    window.addEventListener(
      QUERY_BLOCK_POINTER_CANCEL_EVENT,
      handleBlockCancel
    );
    return () => {
      window.removeEventListener(
        QUERY_BLOCK_POINTER_MOVE_EVENT,
        handleBlockMove
      );
      window.removeEventListener(
        QUERY_BLOCK_POINTER_DROP_EVENT,
        handleBlockDrop
      );
      window.removeEventListener(
        QUERY_BLOCK_POINTER_CANCEL_EVENT,
        handleBlockCancel
      );
    };
  }, [resolveDropTargetAtPoint, onQueryChange, markQueryStart]);

  // Sequential Move (jumping into subgroups / jumping out to parent)
  const handleSequentialMove = useCallback(
    (direction: "up" | "down") => {
      if (!selectedId) return;
      const next = moveNodeSequentially(
        rootGroupRef.current,
        selectedId,
        direction
      );
      applyRootGroupMutation(next);
      setTimeout(() => {
        const el = document.querySelector(`[data-rule-id="${selectedId}"]`);
        if (el && typeof el.scrollIntoView === "function") {
          el.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
      }, 50);
    },
    [selectedId, applyRootGroupMutation]
  );

  // Move sibling up or down within parent
  const handleMoveSibling = useCallback(
    (nodeId: string, direction: "up" | "down") => {
      const currentRoot = rootGroupRef.current;
      const parentInfo = findParentOfNode(currentRoot, nodeId);
      if (!parentInfo) return;
      const { parentGroup, index } = parentInfo;
      const targetIndex = direction === "up" ? index - 1 : index + 1;
      if (targetIndex < 0 || targetIndex >= parentGroup.children.length) {
        return;
      }
      const next = moveNodeInTree(currentRoot, nodeId, parentGroup.id, targetIndex);
      applyRootGroupMutation(next);
    },
    [applyRootGroupMutation]
  );

  // Move out of current group into parent group
  const handleMoveOut = useCallback(
    (nodeId: string) => {
      const currentRoot = rootGroupRef.current;
      const parentInfo = findParentOfNode(currentRoot, nodeId);
      if (!parentInfo) return;
      const { parentGroup } = parentInfo;

      const grandParentInfo = findParentOfNode(currentRoot, parentGroup.id);
      if (!grandParentInfo) return;
      const { parentGroup: grandParent, index: parentIndexInGrandParent } =
        grandParentInfo;

      // Move into grandParent right after parentGroup
      const next = moveNodeInTree(
        currentRoot,
        nodeId,
        grandParent.id,
        parentIndexInGrandParent + 1
      );
      applyRootGroupMutation(next);
    },
    [applyRootGroupMutation]
  );

  const handleDone = () => {
    handleApply();
    onDone();
  };

  const handleUndoClear = useCallback(() => {
    const prev = lastClearedFilterRef.current;
    if (!prev) return;
    lastClearedFilterRef.current = null;
    setLastClearedFilter(null);
    rootGroupRef.current = prev.rootGroup;
    setRootGroup(prev.rootGroup);
    setRawSqlText(prev.rawSqlText);
    setViewMode(prev.viewMode);
    onDraftSqlChange?.(prev.rawSqlText);
    onQueryChange(prev.filterExp);
    if (prev.wasApplied || liveUpdate) {
      markQueryStart();
      onApply(prev.filterExp);
    }
  }, [liveUpdate, onApply, onDraftSqlChange, onQueryChange, markQueryStart]);

  const handleClearAll = () => {
    setHasAttemptedApply(false);
    setQueryError(null);
    setErrorDetailsOpen(false);
    const committedFE = appState.viewState?.viewParams?.filterExp ?? filterExp;
    const hasCommittedFilter = Boolean(
      committedFE && committedFE.opArgs && committedFE.opArgs.length > 0
    );
    const hasActiveError = Boolean(
      appState.viewState?.queryError || queryError
    );
    const shouldCommitClear =
      hasCommittedFilter || hasActiveError || liveUpdateRef.current;

    if (liveUpdateRef.current) {
      markQueryStart();
    }
    const hadConditions =
      Boolean(rawSqlText.trim()) ||
      Boolean(previewSql && previewSql.trim()) ||
      rootGroup.children.some((c) => c.type === "group" || c.relExp != null) ||
      hasCommittedFilter;

    if (hadConditions) {
      const snapshotFilterExp =
        viewMode === "raw" && rawSqlText.trim()
          ? new FilterExp("AND", [new RawSqlRelExp(rawSqlText.trim())])
          : currentFE;
      const snapshot = {
        rootGroup,
        rawSqlText,
        viewMode,
        filterExp: snapshotFilterExp,
        wasApplied: shouldCommitClear,
      };
      setLastClearedFilter(snapshot);
      pushUndoToast({
        message: "Filter cleared",
        actionLabel: "Undo",
        onAction: () => {
          rootGroupRef.current = snapshot.rootGroup;
          setRootGroup(snapshot.rootGroup);
          setRawSqlText(snapshot.rawSqlText);
          setViewMode(snapshot.viewMode);
          onDraftSqlChange?.(snapshot.rawSqlText);
          onQueryChange(snapshot.filterExp);
          if (snapshot.wasApplied || liveUpdateRef.current) {
            markQueryStart();
            onApply(snapshot.filterExp);
          }
          setLastClearedFilter(null);
        },
        kind: "undo",
      });
    }

    const emptyRuleId = genNodeId();
    const emptyGroup: FilterGroupNode = {
      id: genNodeId(),
      type: "group",
      op: "AND",
      children: [
        {
          id: emptyRuleId,
          type: "rule",
          relExp: null,
        },
      ],
    };
    const emptyFE = new FilterExp();
    rootGroupRef.current = emptyGroup;
    setRootGroup(emptyGroup);
    setSelectedId(emptyRuleId);
    setRawSqlText("");
    onDraftSqlChange?.("");
    appliedSqlRef.current = null;
    onQueryChange(emptyFE);
    if (shouldCommitClear) {
      markQueryStart();
      isWaitingForQueryRef.current = true;
      setApplyState("applying");
      onApply(emptyFE);
    }
  };

  const currentFERef = useRef(currentFE);
  currentFERef.current = currentFE;
  const onToggleLiveUpdateRef = useRef(onToggleLiveUpdate);
  onToggleLiveUpdateRef.current = onToggleLiveUpdate;
  const onToggleMaximizeRef = useRef(onToggleMaximize);
  onToggleMaximizeRef.current = onToggleMaximize;
  const handleClearAllRef = useRef(handleClearAll);
  handleClearAllRef.current = handleClearAll;

  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;

  useEffect(() => {
    return subscribeFilterPresets(() => {
      setPresetsVersion((v) => v + 1);
    });
  }, []);

  const handleInsertQueryBlock = useCallback(
    (
      preset: FilterPreset,
      mode: "append" | "replace" = "append",
      joinOp: "AND" | "OR" = "AND"
    ) => {
      const sql = (preset.sql || "").trim();
      if (!sql) return;

      if (mode === "replace") {
        setQueryError(null);
        setErrorDetailsOpen(false);
        if (viewModeRef.current === "raw") {
          setRawSqlText(sql);
          onDraftSqlChangeRef.current?.(sql);
          markQueryStart();
          isWaitingForQueryRef.current = true;
          setApplyState("applying");
          onApply(new FilterExp("AND", [new RawSqlRelExp(sql, preset.name, preset.id)]));
          return;
        }
        const ruleId = genNodeId();
        const replacedRoot: FilterGroupNode = {
          id: genNodeId(),
          type: "group",
          op: "AND",
          children: [
            {
              id: ruleId,
              type: "rule",
              relExp: new RawSqlRelExp(sql, preset.name, preset.id),
            },
          ],
        };
        setHasAttemptedApply(false);
        rootGroupRef.current = replacedRoot;
        setRootGroup(replacedRoot);
        setSelectedId(ruleId);
        const fe = treeToFilterExp(replacedRoot);
        markQueryStart();
        isWaitingForQueryRef.current = true;
        setApplyState("applying");
        onApply(fe);
        return;
      }

      if (viewModeRef.current === "raw") {
        const combined = combineRawSqlWithBlock(rawSqlTextRef.current, sql, joinOp);
        setRawSqlText(combined);
        onDraftSqlChangeRef.current?.(combined);
        if (liveUpdateRef.current) {
          markQueryStart();
        }
        onQueryChange(new FilterExp("AND", [new RawSqlRelExp(combined)]));
        return;
      }

      const currentRoot = rootGroupRef.current;
      let targetGroupId = currentRoot.id;
      let targetIndex = currentRoot.children.length;
      const curSel = selectedIdRef.current;

      if (curSel) {
        const selectedNode = findNodeInTree(currentRoot, curSel);
        if (selectedNode && selectedNode.type === "group") {
          targetGroupId = selectedNode.id;
          targetIndex = selectedNode.children.length;
        } else {
          const parentInfo = findParentOfNode(currentRoot, curSel);
          if (parentInfo) {
            targetGroupId = parentInfo.parentGroup.id;
            targetIndex = parentInfo.index + 1;
          }
        }
      }

      const res = insertQueryBlockIntoTree(
        currentRoot,
        targetGroupId,
        targetIndex,
        {
          id: preset.id,
          name: preset.name,
          sql,
          description: preset.description,
          tags: preset.tags,
          requiredColumns: preset.requiredColumns,
          isBuiltIn: preset.isBuiltIn,
        }
      );
      applyRootGroupMutation(res.nextRoot);
      if (res.insertedId) {
        setSelectedId(res.insertedId);
      }
    },
    [onApply, onQueryChange, applyRootGroupMutation, markQueryStart]
  );

  useEffect(() => {
    if (!registerEditorApi) return;
    registerEditorApi({
      insertQueryBlock: handleInsertQueryBlock,
      getCurrentSql: () =>
        (displaySqlRef.current || rawSqlTextRef.current || "").trim(),
    });
    return () => {
      registerEditorApi(null);
    };
  }, [registerEditorApi, handleInsertQueryBlock]);

  const switchToRawSql = useCallback((focusInput: boolean = true) => {
    if (!rawSqlTextRef.current) {
      let sql = "";
      try {
        sql = currentFERef.current.toSqlWhere(getDefaultDialect(), schema) || "";
      } catch {
        sql = "";
      }
      setRawSqlText(sql);
      onDraftSqlChangeRef.current?.(sql);
    }
    setViewMode("raw");
    if (focusInput && typeof setTimeout === "function") {
      setTimeout(() => {
        rawSqlTextareaRef.current?.focus?.();
      }, 0);
    }
  }, [schema]);

  const handleAddRootRule = useCallback(() => {
    const newRule: FilterRuleNode = {
      id: genNodeId(),
      type: "rule",
      relExp: null,
    };
    setViewMode("tree");
    const currentRoot = rootGroupRef.current;
    const nextRoot: FilterGroupNode = {
      ...currentRoot,
      children: currentRoot.children.concat(newRule),
    };
    applyRootGroupMutation(nextRoot);
    setSelectedId(newRule.id);
  }, [applyRootGroupMutation]);

  const switchToRawSqlRef = useRef(switchToRawSql);
  switchToRawSqlRef.current = switchToRawSql;
  const handleAddRootRuleRef = useRef(handleAddRootRule);
  handleAddRootRuleRef.current = handleAddRootRule;

  useEffect(() => {
    if (requestRawSqlSignal && requestRawSqlSignal > 0) {
      switchToRawSql(true);
    }
  }, [requestRawSqlSignal, switchToRawSql]);

  useEffect(() => {
    return registerZoneActions("filter", {
      v: () => {
        setViewMode("tree");
        return true;
      },
      s: () => {
        switchToRawSqlRef.current(true);
        return true;
      },
      u: () => {
        setViewMode("summary");
        return true;
      },
      a: () => {
        handleAddRootRuleRef.current();
        return true;
      },
      c: () => {
        handleClearAllRef.current();
        return true;
      },
      l: () => {
        onToggleLiveUpdateRef.current(!liveUpdateRef.current);
        return true;
      },
      m: () => {
        onToggleMaximizeRef.current?.();
        return true;
      },
    });
  }, []);

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    handleApply();
  };

  // Keyboard navigation, Ctrl+Z undo clear & Escape key listener
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
        if (lastClearedFilter) {
          const activeEl =
            typeof document !== "undefined"
              ? (document.activeElement as HTMLElement | null)
              : null;
          const tag = activeEl?.tagName?.toUpperCase() || "";
          const isStandardEditable =
            tag === "INPUT" ||
            tag === "TEXTAREA" ||
            Boolean(activeEl && (activeEl as any).isContentEditable);
          const isEmptyRawTextarea =
            viewMode === "raw" &&
            rawSqlTextareaRef.current != null &&
            activeEl === rawSqlTextareaRef.current &&
            rawSqlText.trim() === "";
          if (!isStandardEditable || isEmptyRawTextarea) {
            e.preventDefault();
            handleUndoClear();
            return;
          }
        }
      }

      if (e.key === "Escape") {
        if (nodeContextMenu) {
          setNodeContextMenu(null);
          return;
        }
        if (presetsMenuOpen) {
          setPresetsMenuOpen(false);
          return;
        }
        if (selectedId) {
          setSelectedId(null);
        } else {
          onCancel();
        }
        return;
      }

      if (!selectedId || viewMode !== "tree") return;

      const activeEl = document.activeElement;
      const isInput =
        activeEl &&
        (activeEl.tagName === "INPUT" ||
          activeEl.tagName === "TEXTAREA" ||
          activeEl.tagName === "SELECT");

      if (e.key === "ArrowDown") {
        if (!isInput || e.altKey) {
          e.preventDefault();
          handleSequentialMove("down");
        }
      } else if (e.key === "ArrowUp") {
        if (!isInput || e.altKey) {
          e.preventDefault();
          handleSequentialMove("up");
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    selectedId,
    viewMode,
    handleSequentialMove,
    onCancel,
    lastClearedFilter,
    handleUndoClear,
    presetsMenuOpen,
    nodeContextMenu,
    rawSqlText,
  ]);

  const rawSqlValidation = useMemo(() => {
    if (viewMode !== "raw") return null;
    const text = rawSqlText.trim();
    if (!text) return null;
    if (/^where\s+/i.test(text)) {
      return 'Omit the leading "WHERE" keyword; enter only the predicate condition.';
    }
    let singleQuotes = 0;
    let parenBalance = 0;
    let inSingleQuote = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === "'") {
        if (inSingleQuote && text[i + 1] === "'") {
          i++;
          continue;
        }
        inSingleQuote = !inSingleQuote;
        singleQuotes++;
      } else if (!inSingleQuote) {
        if (ch === "(") parenBalance++;
        else if (ch === ")") parenBalance--;
        if (parenBalance < 0) {
          return "Unexpected closing parenthesis ')' in SQL predicate.";
        }
      }
    }
    if (singleQuotes % 2 !== 0) {
      return "Unclosed string literal (missing closing single quote).";
    }
    if (parenBalance > 0) {
      return "Unclosed parenthesis '(' in SQL predicate.";
    }
    return null;
  }, [viewMode, rawSqlText]);

  const presetMenuItems: TuiContextMenuItem[] = useMemo(() => {
    const allPresets = getAllFilterPresets();
    const items: TuiContextMenuItem[] = allPresets.map((preset) => {
      const compat = checkPresetSchemaCompatibility(preset, schema);
      const missingText =
        !compat.compatible && compat.missingCols.length > 0
          ? `Missing columns: ${compat.missingCols.join(", ")}`
          : undefined;
      return {
        id: `preset-${preset.id}`,
        label: preset.name,
        disabled: !compat.compatible,
        disabledReason: missingText,
        className: !compat.compatible ? "pulex-preset-incompatible" : undefined,
        title: missingText || preset.sql,
        onSelect: () => {
          if (!compat.compatible) return;
          setQueryError(null);
          setErrorDetailsOpen(false);
          setViewMode("raw");
          setRawSqlText(preset.sql);
          onDraftSqlChange?.(preset.sql);
          const fe = new FilterExp("AND", [
            new RawSqlRelExp(preset.sql, preset.name, preset.id),
          ]);
          markQueryStart();
          onApply(fe);
          setPresetsMenuOpen(false);
        },
      };
    });

    items.push({
      id: "preset-save-current",
      label: "+ Save current filter as preset...",
      dividerBefore: true,
      disabled: !(displaySql && displaySql.trim().length > 0),
      disabledReason: !(displaySql && displaySql.trim().length > 0)
        ? "Enter a filter predicate first"
        : undefined,
      onSelect: () => {
        const sql = (displaySql || rawSqlText || "").trim();
        setSavePresetName(suggestPresetNameFromSql(sql));
        setSavePresetOpen(true);
        setImportPresetOpen(false);
        setPresetsMenuOpen(false);
      },
    });

    items.push({
      id: "preset-export-json",
      label: "Export presets JSON",
      onSelect: () => {
        const json = exportFilterPresetsJson();
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(json).catch(() => {});
          setPresetFeedback("Exported presets JSON to clipboard.");
        }
        setPresetsMenuOpen(false);
      },
    });

    items.push({
      id: "preset-import-json",
      label: "Import presets JSON...",
      onSelect: () => {
        setImportPresetOpen(true);
        setSavePresetOpen(false);
        setPresetsMenuOpen(false);
      },
    });

    return items;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schema, displaySql, rawSqlText, presetsVersion, onApply, onDraftSqlChange]);

  const handleOpenPresetsMenu = () => {
    if (!presetsMenuOpen && presetsBtnRef.current?.getBoundingClientRect) {
      const rect = presetsBtnRef.current.getBoundingClientRect();
      setPresetsMenuPos({
        x: Math.max(8, Math.round(rect.left)),
        y: Math.max(8, Math.round(rect.bottom + 4)),
      });
    }
    setPresetsMenuOpen((v) => !v);
  };

  const handleSavePresetSubmit = () => {
    const sql = (displaySql || rawSqlText || "").trim();
    if (!sql) return;
    const name = savePresetName.trim() || suggestPresetNameFromSql(sql);
    saveUserFilterPreset({
      name,
      sql,
    });
    setPresetsVersion((v) => v + 1);
    setSavePresetOpen(false);
    setPresetFeedback(`Saved preset "${name}".`);
  };

  const handleImportPresetsSubmit = () => {
    const res = importFilterPresetsJson(presetImportText);
    if (res.imported.length > 0) {
      setPresetsVersion((v) => v + 1);
      setImportPresetOpen(false);
      setPresetImportText("");
      setPresetFeedback(`Imported ${res.imported.length} filter preset(s).`);
    } else {
      setPresetFeedback(
        res.errors?.[0] || "No valid presets found in JSON."
      );
    }
  };

  const handleOpenNodeContextMenu = useCallback(
    (nodeId: string, x: number, y: number) => {
      setNodeContextMenu({ nodeId, x, y });
    },
    []
  );

  const nodeContextMenuItems: TuiContextMenuItem[] = useMemo(() => {
    if (!nodeContextMenu) return [];
    const currentRoot = rootGroupRef.current;
    const targetNode = findNodeInTree(currentRoot, nodeContextMenu.nodeId);
    if (!targetNode) return [];

    const parentInfo = findParentOfNode(currentRoot, nodeContextMenu.nodeId);
    const destGroupId =
      targetNode.type === "group"
        ? targetNode.id
        : parentInfo
          ? parentInfo.parentGroup.id
          : currentRoot.id;
    const isRootNode = targetNode.id === currentRoot.id;

    const updateGroupOp = (groupId: string, nextOp: reltab.BoolOp) => {
      const updateRec = (g: FilterGroupNode): FilterGroupNode => {
        if (g.id === groupId) {
          return { ...g, op: nextOp };
        }
        return {
          ...g,
          children: g.children.map((ch) =>
            ch.type === "group" ? updateRec(ch) : ch
          ),
        };
      };
      applyRootGroupMutation(updateRec(rootGroupRef.current));
    };

    const addGroupWithOp = (groupId: string, op: reltab.BoolOp) => {
      const firstRuleId = genNodeId();
      const newGroup: FilterGroupNode = {
        id: genNodeId(),
        type: "group",
        op,
        collapsed: false,
        children: [{ id: firstRuleId, type: "rule", relExp: null }],
      };
      const next = insertNodeIntoGroup(
        rootGroupRef.current,
        groupId,
        Number.MAX_SAFE_INTEGER,
        newGroup
      );
      applyRootGroupMutation(next);
      setSelectedId(firstRuleId);
      setNodeContextMenu(null);
    };

    const items: TuiContextMenuItem[] = [
      {
        id: "ctx-add-rule",
        label: "Add Condition",
        onSelect: () => {
          const newId = genNodeId();
          const next = insertNodeIntoGroup(
            rootGroupRef.current,
            destGroupId,
            Number.MAX_SAFE_INTEGER,
            { id: newId, type: "rule", relExp: null }
          );
          applyRootGroupMutation(next);
          setSelectedId(newId);
          setNodeContextMenu(null);
        },
      },
      {
        id: "ctx-add-and",
        label: "Add AND (&) Group",
        onSelect: () => addGroupWithOp(destGroupId, "AND"),
      },
      {
        id: "ctx-add-or",
        label: "Add OR (||) Group",
        onSelect: () => addGroupWithOp(destGroupId, "OR"),
      },
      {
        id: "ctx-add-not",
        label: "Add NOT (!) Group",
        onSelect: () => addGroupWithOp(destGroupId, "NOT"),
      },
    ];

    if (targetNode.type === "group") {
      items.push(
        {
          id: "ctx-op-and",
          label: "Switch to AND (&)",
          dividerBefore: true,
          onSelect: () => {
            updateGroupOp(targetNode.id, "AND");
            setNodeContextMenu(null);
          },
        },
        {
          id: "ctx-op-or",
          label: "Switch to OR (||)",
          onSelect: () => {
            updateGroupOp(targetNode.id, "OR");
            setNodeContextMenu(null);
          },
        },
        {
          id: "ctx-op-not",
          label: "Switch to NOT (!)",
          onSelect: () => {
            updateGroupOp(targetNode.id, "NOT");
            setNodeContextMenu(null);
          },
        }
      );
    }

    if (!isRootNode) {
      items.push(
        {
          id: "ctx-duplicate",
          label: "Duplicate",
          dividerBefore: true,
          onSelect: () => {
            const res = duplicateNodeInTree(
              rootGroupRef.current,
              targetNode.id
            );
            applyRootGroupMutation(res.nextRoot);
            if (res.duplicatedId) setSelectedId(res.duplicatedId);
            setNodeContextMenu(null);
          },
        },
        {
          id: "ctx-delete",
          label: "Delete",
          danger: true,
          onSelect: () => {
            const res = removeNodeFromTree(
              rootGroupRef.current,
              targetNode.id
            );
            applyRootGroupMutation(res.newGroup);
            if (selectedIdRef.current === targetNode.id) {
              setSelectedId(null);
            }
            setNodeContextMenu(null);
          },
        }
      );
    }

    return items;
  }, [nodeContextMenu, applyRootGroupMutation]);

  const arcSightSummaryText = useMemo(
    () => formatArcSightSummary(currentFE, schema),
    [currentFE, schema]
  );

  const copySummarySnippet = useCallback(
    (kind: "summary" | "sql") => {
      const text =
        kind === "summary"
          ? arcSightSummaryText
          : (previewSql || "").trim() || "(no active SQL predicate)";
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        navigator.clipboard
          .writeText(text)
          .then(() => {
            setSummaryCopyNotice(kind);
            setTimeout(() => setSummaryCopyNotice(null), 1500);
          })
          .catch(() => {});
      }
    },
    [arcSightSummaryText, previewSql]
  );

  const renderHighlightedSummary = useCallback((summary: string) => {
    const tokens = summary.split(/(\bAND\b|\bOR\b|\bNOT\b|MatchesFilter)/g);
    return tokens.map((part, idx) => {
      if (part === "AND") {
        return (
          <span key={idx} className="kw-and">
            {part}
          </span>
        );
      }
      if (part === "OR") {
        return (
          <span key={idx} className="kw-or">
            {part}
          </span>
        );
      }
      if (part === "NOT") {
        return (
          <span key={idx} className="kw-not">
            {part}
          </span>
        );
      }
      if (part === "MatchesFilter") {
        return (
          <span key={idx} className="kw-fn">
            {part}
          </span>
        );
      }
      return <React.Fragment key={idx}>{part}</React.Fragment>;
    });
  }, []);

  return (
    <form className="filter-editor" onSubmit={handleFormSubmit}>
      {/* Top action bar: Pure UX ~32px */}
      <div className="filter-editor-top-toolbar">
        <div className="filter-toolbar-left">
          {/* View Mode Switcher: Tree | SQL | Summary */}
          <div className="bp4-button-group bp4-minimal filter-view-mode-group pulex-segmented-pill">
            <Button
              type="button"
              className={`filter-btn-mode ${
                viewMode === "tree" ? "bp4-active" : ""
              }`}
              small
              title="Switch to Tree View (v)"
              onClick={() => setViewMode("tree")}
            >
              <span>Tree</span>{" "}
              <KeyBadge keys="v" group="transform" zone="filter" />
            </Button>
            <Button
              type="button"
              className={`filter-btn-mode ${
                viewMode === "raw" ? "bp4-active" : ""
              }`}
              small
              title="Switch to Raw SQL (s)"
              onClick={() => switchToRawSql(true)}
            >
              <span>SQL</span>{" "}
              <KeyBadge keys="s" group="transform" zone="filter" />
            </Button>
            <Button
              type="button"
              className={`filter-btn-mode ${
                viewMode === "summary" ? "bp4-active" : ""
              }`}
              small
              title="Switch to ArcSight Summary (u)"
              onClick={() => setViewMode("summary")}
            >
              <span>Summary</span>{" "}
              <KeyBadge keys="u" group="transform" zone="filter" />
            </Button>
          </div>

          <label
            className="bp4-control bp4-checkbox filter-realtime-checkbox"
            title="When checked, filters query and updates the main table immediately in real-time (l)"
          >
            <input
              type="checkbox"
              checked={liveUpdate}
              onChange={(e) => onToggleLiveUpdate(e.target.checked)}
            />
            <span className="bp4-control-indicator" />
            <span className="filter-checkbox-label">
              Live{" "}
              <KeyBadge keys="l" group="transform" zone="filter" />
            </span>
          </label>

          <Button
            type="button"
            elementRef={presetsBtnRef}
            className="bp4-minimal pulex-presets-btn"
            small
            rightIcon="caret-down"
            text="Presets"
            aria-haspopup="menu"
            aria-expanded={presetsMenuOpen}
            title="Saved DFIR and custom filter presets"
            onClick={handleOpenPresetsMenu}
          />

          {viewMode === "raw" && (
            <Button
              type="button"
              className="bp4-minimal pulex-syntax-help-btn"
              small
              icon="help"
              aria-label="SQL WHERE syntax help"
              aria-expanded={syntaxHelpOpen}
              aria-controls="pulex-syntax-help-disclosure"
              title="Toggle DuckDB SQL WHERE syntax reference"
              onClick={() => setSyntaxHelpOpen((v) => !v)}
            />
          )}

          {showIncompleteWarning && (
            <span
              className="filter-incomplete-warning"
              title={`${incompleteCount} rule(s) are incomplete and ignored until filled`}
            >
              {incompleteCount} incomplete
            </span>
          )}
        </div>

        {/* Toolbar right: Undo, Latency, Clear, Apply, Close */}
        <div className="filter-toolbar-right">
          {lastClearedFilter && (
            <Button
              type="button"
              className="bp4-minimal pulex-undo-clear-btn"
              icon="undo"
              small
              text="Undo"
              title="Restore previously cleared filter (Ctrl+Z)"
              onClick={handleUndoClear}
            />
          )}
          {Boolean(displaySql && displaySql.trim()) && (
            <span
              className="filter-toolbar-latency"
              role="status"
              aria-label={`Query latency: ${formatFilterLatency(latency)}`}
              title={`Last query latency: ${latency.toFixed(1)}ms`}
            >
              {formatFilterLatency(latency)}
            </span>
          )}
          <Button
            type="button"
            className="bp4-minimal filter-btn-clear"
            small
            icon="trash"
            aria-label="Clear all filter conditions"
            title="Clear all conditions (c)"
            onClick={handleClearAll}
          >
            <KeyBadge keys="c" group="transform" zone="filter" />
          </Button>
          <Button
            type="button"
            className={`filter-btn-apply ${
              applyState === "applied"
                ? "bp4-intent-success is-applied"
                : applyState === "applying"
                ? "bp4-intent-primary is-applying"
                : "bp4-intent-primary"
            }`}
            small
            icon={
              applyState === "applied" ? (
                "tick"
              ) : applyState === "applying" ? (
                <Spinner size={12} intent={Intent.PRIMARY} />
              ) : (
                "play"
              )
            }
            aria-disabled={liveUpdate || applyState === "applying"}
            aria-describedby={
              liveUpdate || applyState === "applying"
                ? "pulex-filter-apply-validation"
                : undefined
            }
            title={
              liveUpdate
                ? "Live update is enabled (table updates automatically)"
                : applyState === "applying"
                ? "Executing DuckDB query..."
                : "Apply filter to main table (Ctrl+Enter)"
            }
            onClick={() => {
              if (liveUpdate || applyState === "applying") {
                return;
              }
              handleApply();
            }}
          >
            <span>
              {applyState === "applied"
                ? "Applied"
                : applyState === "applying"
                ? "Applying..."
                : "Apply"}
            </span>{" "}
            <KeyBadge keys="Ctrl+↵" group="transform" zone="filter" />
          </Button>
          {(liveUpdate || applyState === "applying") && (
            <span
              id="pulex-filter-apply-validation"
              className="sr-only"
              role="status"
            >
              {liveUpdate
                ? "Live update active; changes apply automatically."
                : "Executing DuckDB query..."}
            </span>
          )}
          <Button
            type="button"
            className="bp4-minimal filter-btn-close"
            small
            icon="cross"
            aria-label="Close filter panel"
            title="Close filter panel (or press Esc to cancel)"
            onClick={handleDone}
          />
        </div>
      </div>

      <TuiContextMenuShell
        isOpen={presetsMenuOpen}
        x={presetsMenuPos.x}
        y={presetsMenuPos.y}
        ariaLabel="Filter presets menu"
        items={presetMenuItems}
        onClose={() => setPresetsMenuOpen(false)}
        restoreFocusRef={presetsBtnRef}
        className="pulex-presets-menu"
      />

      <TuiContextMenuShell
        isOpen={Boolean(nodeContextMenu)}
        x={nodeContextMenu?.x ?? 16}
        y={nodeContextMenu?.y ?? 16}
        ariaLabel="Filter node actions"
        items={nodeContextMenuItems}
        onClose={() => setNodeContextMenu(null)}
        className="pulex-filter-node-menu"
      />

      {savePresetOpen && (
        <div className="pulex-preset-save-inline">
          <label htmlFor="pulex-preset-name-input">Preset name:</label>
          <input
            id="pulex-preset-name-input"
            type="text"
            className="bp4-input bp4-small"
            value={savePresetName}
            onChange={(e) => setSavePresetName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleSavePresetSubmit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setSavePresetOpen(false);
              }
            }}
          />
          <Button
            type="button"
            small
            intent={Intent.PRIMARY}
            text="Save"
            onClick={handleSavePresetSubmit}
          />
          <Button
            type="button"
            small
            minimal
            text="Cancel"
            onClick={() => setSavePresetOpen(false)}
          />
        </div>
      )}

      {importPresetOpen && (
        <div className="pulex-preset-save-inline">
          <label htmlFor="pulex-preset-import-input">Paste presets JSON:</label>
          <input
            id="pulex-preset-import-input"
            type="text"
            className="bp4-input bp4-small"
            placeholder='[{"name":"...","sql":"..."}]'
            value={presetImportText}
            onChange={(e) => setPresetImportText(e.target.value)}
          />
          <Button
            type="button"
            small
            intent={Intent.PRIMARY}
            text="Import"
            onClick={handleImportPresetsSubmit}
          />
          <Button
            type="button"
            small
            minimal
            text="Cancel"
            onClick={() => setImportPresetOpen(false)}
          />
        </div>
      )}

      {presetFeedback && (
        <div className="pulex-preset-feedback" role="status" aria-live="polite">
          <span>{presetFeedback}</span>
          <Button
            type="button"
            small
            minimal
            icon="cross"
            aria-label="Dismiss preset notice"
            onClick={() => setPresetFeedback(null)}
          />
        </div>
      )}

      {syntaxHelpOpen && viewMode === "raw" && (
        <div
          id="pulex-syntax-help-disclosure"
          className="pulex-syntax-help-disclosure"
        >
          <strong>SQL WHERE syntax guide:</strong>{" "}
          <code>Channel = &apos;Security&apos; AND EventID IN (4624, 4625)</code>,{" "}
          <code>CommandLine ILIKE &apos;%-enc%&apos;</code>,{" "}
          <code>UtcTime &gt;= &apos;2024-01-01&apos;</code>. Omit the leading{" "}
          <code>WHERE</code> keyword.
        </div>
      )}

      {queryError && (() => {
        const formattedErr = formatQueryError(queryError);
        return (
          <div className="filter-editor-error-banner" role="alert">
            <div className="filter-editor-error-main">
              <span className="filter-editor-error-summary">
                <strong>Query Error:</strong> {formattedErr.summary}
              </span>
              <div className="filter-editor-error-actions">
                {formattedErr.isExpandable && (
                  <Button
                    type="button"
                    className="bp4-minimal bp4-small"
                    text={errorDetailsOpen ? "Hide details" : "Details"}
                    onClick={() => setErrorDetailsOpen((v) => !v)}
                  />
                )}
                <Button
                  type="button"
                  className="bp4-minimal bp4-small"
                  icon="cross"
                  aria-label="Dismiss query error"
                  onClick={() => {
                    setQueryError(null);
                    setErrorDetailsOpen(false);
                  }}
                />
              </div>
            </div>
            {errorDetailsOpen && (
              <pre className="pulex-query-error-details">{formattedErr.detail}</pre>
            )}
          </div>
        );
      })()}

      {/* Main View Area: Either Raw SQL textarea pane or Tree View scroll pane */}
      {viewMode === "raw" ? (
        <div
          ref={rawSqlPaneRef}
          className={`filter-raw-sql-pane${
            isRawDragOver ? " is-query-block-drag-over" : ""
          }`}
          onDragOver={(e) => {
            if (!isQueryBlockDragEvent(e)) return;
            e.preventDefault();
            e.stopPropagation();
            if (e.dataTransfer) {
              e.dataTransfer.dropEffect = "copy";
            }
            if (!isRawDragOver) setIsRawDragOver(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) {
              setIsRawDragOver(false);
            }
          }}
          onDrop={(e) => {
            const droppedBlock = extractQueryBlockFromDropEvent(e);
            if (!droppedBlock) return;
            e.preventDefault();
            e.stopPropagation();
            setIsRawDragOver(false);
            setActiveDraggedQueryBlock(null);
            const combined = combineRawSqlWithBlock(
              rawSqlTextRef.current,
              droppedBlock.sql,
              "AND"
            );
            setRawSqlText(combined);
            onDraftSqlChange?.(combined);
            if (liveUpdateRef.current) {
              markQueryStart();
            }
            onQueryChange(new FilterExp("AND", [new RawSqlRelExp(combined)]));
          }}
        >
          <label htmlFor="pulex-raw-sql-textarea" className="sr-only">
            SQL WHERE predicate
          </label>
          <textarea
            id="pulex-raw-sql-textarea"
            ref={rawSqlTextareaRef}
            className="filter-raw-sql-textarea"
            aria-invalid={rawSqlValidation ? true : undefined}
            aria-describedby={
              rawSqlValidation ? "pulex-raw-sql-validation" : undefined
            }
            value={rawSqlText}
            placeholder="Enter raw SQL WHERE predicate (e.g. Channel = 'Microsoft-Windows-Sysmon/Operational' AND EventID IN (1, 3, 11))..."
            onChange={(e) => {
              const val = e.target.value;
              setRawSqlText(val);
              onDraftSqlChange?.(val);
              const trimmed = val.trim();
              const rawFE = trimmed
                ? new FilterExp("AND", [new RawSqlRelExp(trimmed)])
                : new FilterExp();
              if (liveUpdate) {
                markQueryStart();
              }
              onQueryChange(rawFE);
            }}
          />
          {rawSqlValidation && (
            <div
              id="pulex-raw-sql-validation"
              className="pulex-inline-validation"
              role="alert"
            >
              {rawSqlValidation}
            </div>
          )}
        </div>
      ) : viewMode === "summary" ? (
        <div className="filter-summary-pane" role="region" aria-label="ArcSight condition summary">
          <div className="filter-summary-header">
            <span className="filter-summary-title">ArcSight Condition Summary</span>
            <div className="filter-summary-actions">
              <button
                type="button"
                className="filter-summary-copy-btn"
                onClick={() => copySummarySnippet("summary")}
              >
                {summaryCopyNotice === "summary" ? "Copied Summary" : "Copy Summary"}
              </button>
              <button
                type="button"
                className="filter-summary-copy-btn"
                onClick={() => copySummarySnippet("sql")}
              >
                {summaryCopyNotice === "sql" ? "Copied SQL" : "Copy SQL"}
              </button>
            </div>
          </div>
          <pre className="filter-summary-pre">
            {renderHighlightedSummary(arcSightSummaryText)}
          </pre>
        </div>
      ) : (
        <div
          ref={scrollPaneRef}
          className={`filter-editor-scroll-pane${
            isTreeDragOver ? " is-query-block-drag-over" : ""
          }${draggedId ? " is-reordering" : ""}`}
          onDragOver={(e) => {
            if (!isQueryBlockDragEvent(e)) return;
            e.preventDefault();
            if (e.dataTransfer) {
              e.dataTransfer.dropEffect = "copy";
            }
            if (!isTreeDragOver) setIsTreeDragOver(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) {
              setIsTreeDragOver(false);
            }
          }}
          onDrop={(e) => {
            const droppedBlock = extractQueryBlockFromDropEvent(e);
            if (!droppedBlock) return;
            e.preventDefault();
            e.stopPropagation();
            setIsTreeDragOver(false);
            setActiveDraggedQueryBlock(null);
            handleDropQueryBlock(
              droppedBlock,
              rootGroup.id,
              rootGroup.children.length
            );
          }}
        >
          <div className="filter-arc-tree-header">
            <span className="filter-arc-tree-title">
              <svg
                width="13"
                height="13"
                viewBox="0 0 16 16"
                fill="none"
                stroke="var(--hig-orange, #c96a00)"
                strokeWidth="1.4"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M8 1.8v12.4M1.8 8h12.4M3.6 3.6l8.8 8.8M12.4 3.6l-8.8 8.8" />
                <circle cx="8" cy="8" r="2.1" fill="var(--hig-orange, #c96a00)" stroke="none" />
              </svg>
              <span>Event conditions</span>
            </span>
            <span className="filter-arc-tree-hint">
              Click row to edit &middot; Drag to reorder &middot; Right-click any node
            </span>
          </div>
          <div className="filter-arc-event-root">
            <div
              className="filter-arc-event-row"
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                handleOpenNodeContextMenu(rootGroup.id, e.clientX, e.clientY);
              }}
            >
              <button
                type="button"
                className="filter-arc-collapse-btn"
                aria-expanded={!rootScopeCollapsed}
                aria-label={rootScopeCollapsed ? "Expand event1" : "Collapse event1"}
                onClick={() => setRootScopeCollapsed((v) => !v)}
              >
                {rootScopeCollapsed ? "+" : "-"}
              </button>
              <svg
                width="13"
                height="13"
                viewBox="0 0 16 16"
                fill="none"
                stroke="var(--hig-blue, #007aff)"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M5.5 2.5C4.2 2.5 4 3.5 4 4.8v1.7c0 .8-.7 1.3-1.5 1.5.8.2 1.5.7 1.5 1.5v1.7c0 1.3.2 2.3 1.5 2.3M10.5 2.5c1.3 0 1.5 1 1.5 2.3v1.7c0 .8.7 1.3 1.5 1.5-.8.2-1.5.7-1.5 1.5v1.7c0 1.3-.2 2.3-1.5 2.3" />
              </svg>
              <span className="filter-arc-event-label">event1</span>
            </div>
            {!rootScopeCollapsed && (
              <div className="filter-arc-children">
                <div className="filter-arc-branch">
                  <FilterGroupEditor
                    appState={appState}
                    stateRef={stateRef}
                    schema={schema}
                    group={rootGroup}
                    depth={0}
                    onUpdateGroup={handleUpdateRoot}
                    onMoveNode={handleMoveNode}
                    onDropQueryBlock={handleDropQueryBlock}
                    onMoveSibling={handleMoveSibling}
                    onMoveOut={handleMoveOut}
                    draggedId={draggedId}
                    setDraggedId={setDraggedId}
                    pointerDropTarget={pointerDropTarget}
                    onStartNodeDrag={startNodePointerDrag}
                    selectedId={selectedId}
                    onSelectNode={handleSelectNode}
                    onCollapseRow={() => setSelectedId(null)}
                    onOpenContextMenu={handleOpenNodeContextMenu}
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      {dragGhost && (
        <div
          className="filter-drag-ghost"
          aria-hidden="true"
          style={{
            left: `${dragGhost.x + 14}px`,
            top: `${dragGhost.y - 12}px`,
          }}
        >
          <span className="filter-drag-ghost-grip" aria-hidden="true">
            &#8942;&#8942;
          </span>
          <span className="filter-drag-ghost-label">{dragGhost.label}</span>
        </div>
      )}
    </form>
  );
};
