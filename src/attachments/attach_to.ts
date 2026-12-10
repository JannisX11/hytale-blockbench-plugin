//! Copyright (C) 2025 Hypixel Studios Canada inc.
//! Licensed under the GNU General Public License, see LICENSE.MD

import { CustomMenuItem } from "blockbench-types/generated/interface/menu";
import { track } from "../cleanup";
import { FORMAT_IDS, isHytaleFormat } from "../formats";
import { isUnloaded } from "./unload";
import { pushReloadUndo } from "./watcher";
import { reparseAttachment } from "./rebuild";

type ParentedCollection = Collection & { attach_to: string };
type ParentChange = [Collection, Collection | undefined];
// Undo entries outlive Collection objects (delete + undo recreates them), so they reference uuids
type ParentChangeRecord = [string, string];

function getAttachments(): Collection[] {
	return Collection.all.filter(c => c.export_codec === 'blockymodel');
}
/** Attachment roots by uuid, the first lister winning */
function getAttachmentRoots(): Map<string, Collection> {
	let roots = new Map<string, Collection>();
	for (let collection of getAttachments()) {
		for (let uuid of collection.children) {
			if (!roots.has(uuid)) roots.set(uuid, collection);
		}
	}
	return roots;
}

// Roots, owners found and plain collections read once for the call running in withOwnershipScope, dropped when it returns
let scopedRoots: Map<string, Collection> | null | undefined;
let scopedOwners = new Map<OutlinerNode, Collection | undefined>();
let scopedHasPlain = false;
/** Runs a call that looks up many owners and can't change the outliner, such as a render, reading the attachment roots once for it */
export function withOwnershipScope<T>(fn: () => T): T {
	if (scopedRoots !== undefined) return fn();
	scopedRoots = null;
	try {
		return fn();
	} finally {
		scopedRoots = undefined;
		scopedOwners.clear();
	}
}

/** The nearest attachment root at or above a node, remembered per node for the scope */
function getScopedRootOwner(node: OutlinerNode, roots: Map<string, Collection>): Collection | undefined {
	if (scopedOwners.has(node)) return scopedOwners.get(node);
	let parent = node.parent;
	let owner = roots.get(node.uuid) ?? (parent instanceof OutlinerNode ? getScopedRootOwner(parent, roots) : undefined);
	scopedOwners.set(node, owner);
	return owner;
}

/** The attachment a node belongs to: the nearest attachment root at or above it. Read from the outliner on each call, never stored, so it can't go stale */
export function getOwningAttachment(node: OutlinerNode): Collection | undefined {
	if (scopedRoots !== undefined) {
		if (!scopedRoots) {
			scopedRoots = getAttachmentRoots();
			scopedHasPlain = Collection.all.some(c => c.export_codec !== 'blockymodel');
		}
		let owner = getScopedRootOwner(node, scopedRoots);
		if (owner) return owner;
		return node.parent === 'root' ? getScopeOwner(node) : undefined;
	}
	let chain: string[] = [];
	for (let current: OutlinerNode | 'root' = node; current instanceof OutlinerNode; current = current.parent) {
		chain.push(current.uuid);
	}
	// One pass over the attachments: the nearest listed level wins, the first lister on a tie
	let owner: Collection | undefined;
	let nearest = chain.length;
	for (let collection of Collection.all) {
		for (let uuid of collection.children) {
			let level = chain.indexOf(uuid);
			// Codec read only on a match: collection getters are reactive and this runs per UV face
			if (level != -1 && level < nearest && collection.export_codec === 'blockymodel') {
				nearest = level;
				owner = collection;
			}
		}
		if (nearest == 0) break;
	}
	if (owner) return owner;
	// Root-level shapes aren't listed as collection children
	if (node.parent === 'root') return getScopeOwner(node);
}
function getScopeOwner(node: OutlinerNode): Collection | undefined {
	if (!node.scope) return;
	return Collection.all.find(c => c.export_codec === 'blockymodel' && c.scope == node.scope);
}

/** Every node's owning attachment in one pass down the outliner, for steps that look up many nodes */
export function getAttachmentOwners(): Map<OutlinerNode, Collection> {
	let roots = getAttachmentRoots();
	let owners = new Map<OutlinerNode, Collection>();
	let visit = (node: OutlinerNode, inherited: Collection | undefined) => {
		let owner = roots.get(node.uuid) ?? inherited;
		if (owner) owners.set(node, owner);
		if (node instanceof Group) {
			for (let child of node.children) visit(child, owner);
		}
	};
	for (let node of Outliner.root) {
		visit(node, undefined);
		let scope_owner = !owners.has(node) && getScopeOwner(node);
		if (scope_owner) owners.set(node, scope_owner);
	}
	return owners;
}

/** Attachment collections in Hytale formats, whose membership the overrides below define */
function isAttachment(collection: Collection): boolean {
	return isHytaleFormat() && collection.export_codec === 'blockymodel';
}

/** All children of several collections, with one ownership pass for the attachments among them */
export function getAllChildrenOf(collections: Collection[]): OutlinerNode[] {
	let attachments = new Set(collections.filter(isAttachment));
	let nodes: OutlinerNode[] = [];
	if (attachments.size) {
		let owners = getAttachmentOwners();
		nodes = Outliner.nodes.filter(node => attachments.has(owners.get(node)!));
	}
	for (let collection of collections) {
		if (!attachments.has(collection)) nodes.push(...collection.getAllChildren());
	}
	return nodes;
}

/** Same result as `Collection.all.find(c => c.contains(node))`, looking up the owning attachment once */
export function findCollectionOf(node: OutlinerNode): Collection | undefined {
	if (!isHytaleFormat()) return Collection.all.find(c => c.contains(node));
	let owner = getOwningAttachment(node);
	// Without plain collections the first match is the owner
	if (scopedRoots && !scopedHasPlain) return owner;
	for (let collection of Collection.all) {
		if (collection === owner) return collection;
		if (collection.export_codec !== 'blockymodel' && collection.contains(node)) return collection;
	}
}

export function getAttachParent(collection: Collection): Collection | undefined {
	let uuid = (collection as ParentedCollection).attach_to;
	return uuid ? Collection.all.find(c => c.uuid === uuid) : undefined;
}

/** Attachments a collection can bind to, outermost first, ending with its direct parent */
export function getAttachChain(collection: Collection | undefined): Collection[] {
	let chain: Collection[] = [];
	let parent = collection && getAttachParent(collection);
	while (parent && parent !== collection && !chain.includes(parent)) {
		chain.unshift(parent);
		parent = getAttachParent(parent);
	}
	return chain;
}

/** Attachments bound to this one, directly or indirectly, parents before children */
export function getAttachDependents(collection: Collection): Collection[] {
	let dependents: Collection[] = [];
	let queue = [collection];
	while (queue.length) {
		let current = queue.shift()!;
		for (let child of Collection.all) {
			if (child === collection || dependents.includes(child) || getAttachParent(child) !== current) continue;
			dependents.push(child);
			queue.push(child);
		}
	}
	return dependents;
}

function applyAttachParents(records: ParentChangeRecord[]) {
	for (let [uuid, parent_uuid] of records) {
		let collection = Collection.all.find(c => c.uuid === uuid);
		if (!collection || (collection as ParentedCollection).attach_to === parent_uuid) continue;
		reparseAttachment(collection, () => { (collection as ParentedCollection).attach_to = parent_uuid; });
	}
}

/** Changes attachment parents as one undo step */
export function setAttachParents(changes: ParentChange[], message = 'Change attachment parent') {
	changes = changes.filter(([collection, parent]) => getAttachParent(collection) !== parent);
	if (!changes.length) return;
	let before: ParentChangeRecord[] = changes.map(([collection]) => [collection.uuid, (collection as ParentedCollection).attach_to ?? '']);
	let after: ParentChangeRecord[] = changes.map(([collection, parent]) => [collection.uuid, parent?.uuid ?? '']);
	applyAttachParents(after);
	pushReloadUndo(before, after, message, applyAttachParents);
}

/** Before removing attachments, re-binds those attached to them to the nearest remaining parent */
export function releaseDependents(removed: Collection[]) {
	let changes: ParentChange[] = [];
	for (let collection of Collection.all) {
		if (removed.includes(collection)) continue;
		let parent = getAttachParent(collection);
		if (!parent || !removed.includes(parent)) continue;
		while (parent && removed.includes(parent)) parent = getAttachParent(parent);
		changes.push([collection, parent]);
	}
	setAttachParents(changes, 'Release attached attachments');
}

export function setupAttachTo() {
	let attach_to_property = new Property(Collection, 'string', 'attach_to', {
		default: '',
		condition: {formats: FORMAT_IDS},
	});
	track(attach_to_property);

	// Attachments nest inside each other's groups, so membership stops at the nearest attachment root
	let original_contains = Collection.prototype.contains;
	let original_get_children = Collection.prototype.getChildren;
	let original_get_all_children = Collection.prototype.getAllChildren;
	Collection.prototype.contains = function(this: Collection, node: OutlinerNode) {
		if (!isAttachment(this)) return original_contains.call(this, node);
		return getOwningAttachment(node) === this;
	};
	Collection.prototype.getChildren = function(this: Collection) {
		if (!isAttachment(this)) return original_get_children.call(this);
		return this.children.map(uuid => OutlinerNode.uuids[uuid]).filter(Boolean);
	};
	Collection.prototype.getAllChildren = function(this: Collection) {
		if (!isAttachment(this)) return original_get_all_children.call(this);
		let owners = getAttachmentOwners();
		return Outliner.nodes.filter(node => owners.get(node) === this);
	};
	track({
		delete() {
			Collection.prototype.contains = original_contains;
			Collection.prototype.getChildren = original_get_children;
			Collection.prototype.getAllChildren = original_get_all_children;
		}
	});

	let attach_to_menu: CustomMenuItem = {
		id: 'hytale_attach_to',
		name: 'Attach To',
		icon: 'link',
		condition: () => Collection.selected.length == 1 && Collection.selected[0].export_codec === 'blockymodel' && !isUnloaded(Collection.selected[0]),
		children() {
			let collection = Collection.selected[0];
			let current = getAttachParent(collection);
			let excluded = [collection, ...getAttachDependents(collection)];
			let entry = (name: string, target: Collection | undefined): CustomMenuItem => ({
				name,
				icon: current === target ? 'radio_button_checked' : 'radio_button_unchecked',
				click: () => setAttachParents([[collection, target]]),
			});
			let items: CustomMenuItem[] = [entry('Main Model', undefined)];
			for (let candidate of getAttachments()) {
				if (excluded.includes(candidate)) continue;
				items.push(entry(candidate.name, candidate));
			}
			return items;
		}
	};
	Collection.menu.addAction(attach_to_menu, '#settings');
	track({
		delete() {
			Collection.menu.removeAction('hytale_attach_to');
		}
	});
}
