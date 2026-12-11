(() => {
  // src/cleanup.ts
  var list = [];
  function track(...items) {
    list.push(...items);
  }
  function trackTimeout(interval_code) {
    list.push({
      delete() {
        clearTimeout(interval_code);
      }
    });
    return interval_code;
  }
  function cleanup() {
    for (let deletable of list) {
      try {
        deletable.delete();
      } catch (error) {
        console.error(error);
      }
    }
    list.empty();
  }

  // src/config.ts
  var Config = {
    json_compile_options: {
      indentation: "  ",
      final_newline: false
    }
  };

  // src/util.ts
  function qualifiesAsMainShape(object) {
    return object instanceof Cube && object.rotation.allEqual(0);
  }
  function cubeIsQuad(cube) {
    if (!cube.size().some((val) => val == 0)) return false;
    let faces = Object.keys(cube.faces).filter((fkey) => cube.faces[fkey].texture !== null);
    if (faces.length > 1) return false;
    return true;
  }
  function getMainShape(group) {
    return group.children.find(qualifiesAsMainShape);
  }
  function isGamePiece(group) {
    return group.is_piece === true && !getMainShape(group);
  }
  function isPieceNode(node) {
    return node.shape?.type == "none" && node.shape?.settings?.isPiece === true;
  }
  function getBoneAnchor(bone) {
    let shape = getMainShape(bone);
    if (shape) return shape.from.slice().V3_add(shape.to).V3_divide(2, 2, 2);
    return bone.origin.slice().V3_add(bone.original_offset ?? [0, 0, 0]);
  }

  // src/texture.ts
  function updateUVSize(texture) {
    let size = [texture.width, texture.display_height];
    let frames = texture.frameCount;
    if (settings.detect_flipbook_textures.value == false || frames <= 2 || frames % 1) {
      size[1] = texture.height;
    }
    texture.uv_width = size[0];
    texture.uv_height = size[1];
  }
  function setupTextureHandling() {
    let setting3 = new Setting("preview_selected_texture", {
      name: "Preview Selected Texture",
      description: "When selecting a texture in a Hytale format, preview the texture on the model instantly",
      category: "preview",
      type: "toggle",
      value: true
    });
    track(setting3);
    let picked = null;
    let last_shown = null;
    let handler = Blockbench.on("select_texture", (arg) => {
      if (!isHytaleFormat()) return;
      let texture = arg.texture;
      if (Modes.paint) picked = { texture, elements: Outliner.selected.slice() };
      if (setting3.value) {
        let texture_group = texture.getGroup();
        if (texture_group) {
          let collection = Collection.all.find((c) => c.name == texture_group.name);
          if (collection) {
            collection.texture = texture.uuid;
            Canvas.updateAllFaces(texture);
          }
        } else {
          texture.setAsDefaultTexture();
        }
      }
      UVEditor.vue.updateTexture();
    });
    track(handler);
    let vue = UVEditor.vue;
    let originalUpdateTexture = vue.updateTexture;
    vue.updateTexture = function() {
      originalUpdateTexture.call(this);
      if (!isHytaleFormat()) return;
      let texture = getPreferredTexture(this.texture);
      if (texture && texture != this.texture) {
        this.texture = texture;
        if (!UVEditor.isBoxUV() && UVEditor.auto_grid) {
          UVEditor.grid = texture.width / UVEditor.getUVWidth();
        }
        this.layer = texture.selected_layer || null;
        UVEditor.updateSelectionOutline();
        this.updateTextureCanvas();
      }
      if (this.texture instanceof Texture) last_shown = this.texture;
    };
    track({
      delete() {
        vue.updateTexture = originalUpdateTexture;
      }
    });
    function getPreferredTexture(current) {
      if (picked && isPickStillValid(picked)) return picked.texture;
      picked = null;
      if (current === 0) {
        let face_texture = getFirstFaceTexture();
        if (face_texture) return face_texture;
      }
      let nothing_selected = !UVEditor.getMappableElements().length && !TextureMesh.selected.length;
      if (!(current instanceof Texture) && nothing_selected && last_shown && Texture.all.includes(last_shown)) {
        return last_shown;
      }
      return current instanceof Texture ? current : null;
    }
    function getFirstFaceTexture() {
      for (let element of UVEditor.getMappableElements()) {
        let texture = getFirstTextureOf(element);
        if (texture) return texture;
      }
    }
    function getFirstTextureOf(element) {
      let keys = /* @__PURE__ */ new Set([...UVEditor.getSelectedFaces(element), ...Object.keys(element.faces)]);
      for (let key of keys) {
        let texture = element.faces[key]?.getTexture();
        if (texture instanceof Texture) return texture;
      }
    }
    function isPickStillValid(pick) {
      let selection = Outliner.selected;
      return Modes.paint && Texture.all.includes(pick.texture) && selection.length == pick.elements.length && selection.every((el) => pick.elements.includes(el));
    }
  }

  // src/attachments/held.ts
  function isHeld(collection) {
    return collection.held === true;
  }
  function setHeld(collection, held) {
    collection.held = held;
  }
  function isHeldModel(path, root) {
    if (/[\\/](Armors|Cosmetics|Characters|Attachments)[\\/]/i.test(path)) return false;
    if (!root) return false;
    return !root.piece || /^[RL]-Attachment$/.test(root.name);
  }
  function detectHeld(json, path) {
    let root = json.nodes?.[0];
    return isHeldModel(path, root && { name: root.name, piece: isPieceNode(root) });
  }
  function detectProjectHeld() {
    let root = Outliner.root.find((node) => (node instanceof Group || node instanceof Cube) && !getOwningAttachment(node));
    return isHeldModel(Project.export_path ?? "", root && { name: root.name, piece: root instanceof Group && isGamePiece(root) });
  }
  function setupHeld() {
    let held_property = new Property(Collection, "boolean", "held", {
      default: false,
      condition: { formats: FORMAT_IDS }
    });
    track(held_property);
  }

  // src/attachments/collection_color.ts
  var SCOPE_CLASS = "hytale_scope_override";
  var COLOR_CLASS = "hytale_collection_colored";
  var COLOR_VAR = "--hytale-collection-color";
  var BORDER_VAR = "--hytale-collection-border";
  var colorUpdatePending = false;
  var minimalColoring = false;
  function scheduleColorUpdate() {
    if (colorUpdatePending) return;
    colorUpdatePending = true;
    requestAnimationFrame(() => {
      colorUpdatePending = false;
      applyCollectionColors();
    });
  }
  function hexToRgba(hex, alpha) {
    let r = parseInt(hex.slice(1, 3), 16);
    let g = parseInt(hex.slice(3, 5), 16);
    let b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  function getMarker(collection) {
    let colorIndex = collection.color;
    return colorIndex != null && colorIndex >= 0 ? markerColors[colorIndex % markerColors.length] : null;
  }
  function setStyle(el, property, value) {
    if (el.style.getPropertyValue(property) === value) return;
    if (value) el.style.setProperty(property, value);
    else el.style.removeProperty(property);
  }
  function applyCollectionColors() {
    if (!isHytaleFormat()) return;
    const outlinerPanel = Panels.outliner?.node;
    if (outlinerPanel) {
      let owners = getAttachmentOwners();
      for (let li of outlinerPanel.querySelectorAll("li.outliner_node")) {
        let obj = li.querySelector(":scope > .outliner_object");
        if (!obj) continue;
        let node = OutlinerNode.uuids[li.id];
        let owner = node && owners.get(node);
        let marker = owner && getMarker(owner);
        obj.classList.toggle(SCOPE_CLASS, !!owner);
        obj.classList.toggle(COLOR_CLASS, !!marker);
        setStyle(obj, COLOR_VAR, marker && !minimalColoring ? hexToRgba(marker.pastel, 0.12) : "");
        setStyle(obj, BORDER_VAR, marker ? marker.standard : "");
      }
    }
    const collectionsPanel = Panels.collections?.node;
    if (collectionsPanel) {
      for (let li of collectionsPanel.querySelectorAll("li.collection")) {
        let collection = Collection.all.find((c) => c.uuid === li.getAttribute("uuid"));
        let attachment = collection?.export_codec === "blockymodel" ? collection : void 0;
        let marker = attachment && getMarker(attachment);
        li.classList.toggle(SCOPE_CLASS, !!attachment);
        li.classList.toggle(COLOR_CLASS, !!marker);
        setStyle(li, BORDER_VAR, marker ? marker.standard : "");
        let icon = li.querySelector(":scope > i.material-icons");
        if (!icon) continue;
        let type = attachment && (isHeld(attachment) ? "pan_tool" : "checkroom");
        if (type && icon.textContent !== type) icon.textContent = type;
        icon.classList.toggle("hytale_collection_icon_colored", !!marker);
        setStyle(icon, "color", marker ? marker.standard : "");
      }
    }
  }
  function setupCollectionColor() {
    let colorProperty = new Property(Collection, "number", "color", {
      default: -1,
      condition: { formats: FORMAT_IDS }
    });
    track(colorProperty);
    let colorMenuItem = {
      id: "set_collection_color",
      name: "menu.cube.color",
      icon: "color_lens",
      condition: { formats: FORMAT_IDS },
      children() {
        let items = [
          {
            icon: "block",
            name: "generic.none",
            click() {
              Undo.initEdit({ collections: Collection.selected });
              for (let collection of Collection.selected) {
                collection.color = -1;
              }
              Undo.finishEdit("Remove collection color");
              applyCollectionColors();
            }
          }
        ];
        for (let i = 0; i < markerColors.length; i++) {
          let color = markerColors[i];
          items.push({
            icon: "bubble_chart",
            color: color.standard,
            name: color.name || "cube.color." + color.id,
            click() {
              Undo.initEdit({ collections: Collection.selected });
              for (let collection of Collection.selected) {
                collection.color = i;
              }
              Undo.finishEdit("Set collection color");
              applyCollectionColors();
            }
          });
        }
        return items;
      }
    };
    Collection.menu.addAction(colorMenuItem, "#settings");
    track({
      delete() {
        Collection.menu.removeAction("set_collection_color");
      }
    });
    let setting3 = new Setting("minimal_attachment_coloring", {
      name: "Subtle Attachment Colors",
      category: "edit",
      description: "Colored attachments will only show a thin line indicator in the outliner instead of a full row highlight.",
      type: "toggle",
      value: false,
      onChange(value) {
        minimalColoring = value;
        applyCollectionColors();
      }
    });
    minimalColoring = setting3.value;
    track(setting3);
    let style = Blockbench.addCSS(`
		.${SCOPE_CLASS} {
			--color-scope: transparent !important;
		}
		.outliner_object.${COLOR_CLASS}:not(.selected) {
			background-color: var(${COLOR_VAR});
		}
		.${COLOR_CLASS} {
			border-left-color: var(${BORDER_VAR}) !important;
		}
	`);
    let hookFinishedEdit = Blockbench.on("finished_edit", scheduleColorUpdate);
    let hookSelectMode = Blockbench.on("select_mode", scheduleColorUpdate);
    let hookSelection = Blockbench.on("update_selection", scheduleColorUpdate);
    let outlinerList = Panels.outliner?.node?.querySelector("#cubes_list");
    let outlinerObserver = null;
    if (outlinerList) {
      outlinerObserver = new MutationObserver(scheduleColorUpdate);
      outlinerObserver.observe(outlinerList, { childList: true, subtree: true });
    }
    let collectionsList = Panels.collections?.node?.querySelector("#collections_list");
    let collectionsObserver = null;
    if (collectionsList) {
      collectionsObserver = new MutationObserver(scheduleColorUpdate);
      collectionsObserver.observe(collectionsList, { childList: true, subtree: true, characterData: true });
    }
    setTimeout(applyCollectionColors, 100);
    track(hookFinishedEdit, hookSelectMode, hookSelection, style, {
      delete() {
        outlinerObserver?.disconnect();
        collectionsObserver?.disconnect();
        Panels.outliner?.node?.querySelectorAll(`.${SCOPE_CLASS}`).forEach((el) => {
          el.style.removeProperty(COLOR_VAR);
          el.style.removeProperty(BORDER_VAR);
          el.classList.remove(SCOPE_CLASS, COLOR_CLASS);
        });
        Panels.collections?.node?.querySelectorAll(`.${SCOPE_CLASS}`).forEach((el) => {
          el.style.removeProperty(BORDER_VAR);
          el.classList.remove(SCOPE_CLASS, COLOR_CLASS);
        });
        Panels.collections?.node?.querySelectorAll(".hytale_collection_icon_colored").forEach((el) => {
          el.style.removeProperty("color");
          el.classList.remove("hytale_collection_icon_colored");
        });
        Panels.collections?.node?.querySelectorAll("li.collection > i.material-icons").forEach((el) => {
          el.textContent = "inventory_2";
        });
      }
    });
  }

  // src/attachments/delete.ts
  function joinUndoSteps(entries, message) {
    if (entries.length < 2) return;
    Undo.history.splice(Undo.history.length - entries.length, entries.length);
    Undo.index = Undo.history.length;
    pushReloadUndo("undo", "redo", message, (direction) => {
      if (direction == "undo") {
        entries.slice().reverse().forEach((entry) => Undo.loadSave(entry.before, entry.post));
      } else {
        entries.forEach((entry) => Undo.loadSave(entry.post, entry.before));
      }
    });
  }
  function removeAttachments(collections, message) {
    let previous_entries = new Set(Undo.history);
    releaseDependents(collections);
    let remove_elements = [];
    let remove_groups = [];
    let textures = [];
    let texture_groups = [];
    let attachments = collections.filter((c) => c.export_codec === "blockymodel");
    for (let child of getAllChildrenOf(attachments)) {
      if (child instanceof Group) remove_groups.push(child);
      else if (child instanceof OutlinerElement) remove_elements.push(child);
    }
    for (let collection of attachments) {
      let texture_group = TextureGroup.all.find((tg) => tg.name === collection.name);
      if (texture_group) {
        textures.safePush(...Texture.all.filter((t) => t.group === texture_group.uuid));
        texture_groups.push(texture_group);
      }
    }
    Undo.initEdit({
      collections,
      groups: remove_groups,
      elements: remove_elements,
      outliner: true,
      texture_groups,
      textures
    });
    collections.forEach((c) => {
      unwatchCollection(c);
      Collection.all.remove(c);
    });
    collections.empty();
    textures.forEach((t) => t.remove(true));
    textures.empty();
    texture_groups.forEach((t) => t.remove());
    texture_groups.empty();
    remove_groups.forEach((group) => group.remove());
    remove_groups.empty();
    remove_elements.forEach((element) => element.remove());
    remove_elements.empty();
    updateSelection();
    Undo.finishEdit(message);
    joinUndoSteps(Undo.history.filter((entry) => !previous_entries.has(entry)), message);
  }
  function setupDelete() {
    let shared_delete = SharedActions.add("delete", {
      subject: "collection",
      priority: 1,
      condition: () => Prop.active_panel == "collections" && isHytaleFormat() && Collection.selected.some((c) => c.export_codec === "blockymodel"),
      run() {
        removeAttachments(Collection.selected.slice(), "Remove attachment");
      }
    });
    track(shared_delete);
  }

  // src/attachments/collection_folder.ts
  var GROUP_CLASS = "hytale_collection_folder";
  var HEAD_CLASS = "hytale_collection_folder_head";
  var LIST_CLASS = "hytale_collection_folder_list";
  var MEMBER_ATTR = "data-hytale-folder";
  var folders = [];
  var updatePending = false;
  var observer = null;
  function fc(c) {
    return c;
  }
  function fp() {
    return Project;
  }
  function uniqueFolderName(base) {
    let names = new Set(folders.map((f) => f.name));
    if (!names.has(base)) return base;
    for (let i = 2; ; i++) {
      let name = `${base} ${i}`;
      if (!names.has(name)) return name;
    }
  }
  function syncToProject() {
    if (!Project) return;
    fp().collection_folders = folders.map((f) => f.getSaveCopy());
  }
  function loadFromProject() {
    folders.length = 0;
    if (!Project) return;
    let data = fp().collection_folders;
    if (!Array.isArray(data)) return;
    for (let entry of data) folders.push(new CollectionFolder(entry));
    folders.sort((a, b) => a.order - b.order);
  }
  function recordFolders(entry, before) {
    if (!entry) return;
    entry.folders_before = before;
    entry.folders_after = folders.map((f) => f.getSaveCopy());
  }
  function setFolder(collections, folderUuid, undoLabel, changeFolders) {
    let before = folders.map((f) => f.getSaveCopy());
    Undo.initEdit({ collections });
    changeFolders?.();
    for (let c of collections) fc(c).folder = folderUuid;
    syncToProject();
    recordFolders(Undo.finishEdit(undoLabel), before);
    scheduleUpdate();
  }
  function scheduleUpdate() {
    if (updatePending) return;
    updatePending = true;
    requestAnimationFrame(() => {
      updatePending = false;
      injectFolderDOM();
    });
  }
  var CollectionFolder = class {
    uuid;
    name;
    folded;
    order;
    menu;
    constructor(data) {
      this.uuid = data?.uuid ?? guid();
      this.name = data?.name ?? uniqueFolderName("Set");
      this.folded = data?.folded ?? false;
      this.order = data?.order ?? folders.length;
      this.menu = new Menu("collection_folder", [
        { id: "rename", name: "generic.rename", icon: "text_format", click: () => this.rename() },
        { id: "resolve", name: "menu.texture_group.resolve", icon: "fa-leaf", click: () => this.remove() },
        { id: "delete_all", name: "Delete Set and Attachments", icon: "delete_forever", click: () => this.removeWithAttachments() }
      ]);
    }
    add() {
      if (!folders.includes(this)) folders.push(this);
      syncToProject();
      scheduleUpdate();
      return this;
    }
    remove() {
      setFolder(this.getCollections(), "", "Remove collection folder", () => folders.remove(this));
    }
    removeWithAttachments() {
      let before = folders.map((f) => f.getSaveCopy());
      removeAttachments(this.getCollections(), "Delete set and attachments");
      folders.remove(this);
      syncToProject();
      recordFolders(Undo.history[Undo.history.length - 1], before);
      scheduleUpdate();
    }
    rename() {
      Blockbench.textPrompt("generic.rename", this.name, (name) => {
        if (name && name !== this.name) {
          this.name = name;
          syncToProject();
          scheduleUpdate();
        }
      });
    }
    toggle() {
      this.folded = !this.folded;
      syncToProject();
      scheduleUpdate();
    }
    getCollections() {
      return Collection.all.filter((c) => c.folder === this.uuid);
    }
    getSaveCopy() {
      return { uuid: this.uuid, name: this.name, folded: this.folded, order: this.order };
    }
    showContextMenu(event) {
      this.menu.open(event, this);
    }
    static get all() {
      return folders;
    }
  };
  function getUngroupedCollections() {
    return Collection.all.filter((c) => {
      let f = fc(c).folder;
      return !f || !folders.find((folder) => folder.uuid === f);
    });
  }
  function unwrapFolderDOM(list2) {
    list2.querySelectorAll(`.${GROUP_CLASS}`).forEach((group) => {
      let children = group.querySelectorAll(":scope > ." + LIST_CLASS + " > li.collection");
      children.forEach((el) => {
        el.style.removeProperty("display");
        el.removeAttribute(MEMBER_ATTR);
        list2.insertBefore(el, group);
      });
      group.remove();
    });
  }
  function getFolderLayoutKey(sorted) {
    let folderKeys = sorted.map((folder) => {
      let collections = folder.getCollections();
      let loaded = collections.filter((c) => !isUnloaded(c));
      return [folder.uuid, folder.name, folder.folded, collections.map((c) => c.uuid), loaded.length, loaded.some((c) => c.getVisibility())];
    });
    return JSON.stringify([folderKeys, getUngroupedCollections().map((c) => c.uuid)]);
  }
  var renderedLayoutKey = "";
  function folderDOMMatches(list2, sorted) {
    let rendered = new Set(Array.from(list2.querySelectorAll("li.collection")).map((el) => el.getAttribute("uuid")));
    let uuidsOf = (collections) => collections.map((c) => c.uuid).filter((uuid) => rendered.has(uuid));
    let top = Array.from(list2.children).filter((el) => el.classList.contains(GROUP_CLASS) || el.matches("li.collection"));
    let ungrouped = uuidsOf(getUngroupedCollections());
    if (top.length != sorted.length + ungrouped.length) return false;
    for (let i = 0; i < sorted.length; i++) {
      let group = top[i];
      let head = group.querySelector(`:scope > .${HEAD_CLASS}`);
      if (!group.classList.contains(GROUP_CLASS) || head?.getAttribute("data-folder-uuid") !== sorted[i].uuid) return false;
      let members = Array.from(group.querySelectorAll(`:scope > .${LIST_CLASS} > li.collection`)).map((el) => el.getAttribute("uuid"));
      if (members.join() !== uuidsOf(sorted[i].getCollections()).join()) return false;
    }
    return top.slice(sorted.length).map((el) => el.getAttribute("uuid")).join() === ungrouped.join();
  }
  function injectFolderDOM() {
    if (!isHytaleFormat()) return;
    let list2 = Panels.collections?.node?.querySelector("#collections_list");
    if (!list2) return;
    let sorted = folders.slice().sort((a, b) => a.order - b.order);
    let layoutKey = getFolderLayoutKey(sorted);
    if (layoutKey === renderedLayoutKey && folderDOMMatches(list2, sorted)) return;
    renderedLayoutKey = layoutKey;
    observer?.disconnect();
    unwrapFolderDOM(list2);
    let collectionEls = Array.from(list2.querySelectorAll(":scope > li.collection"));
    function findEl(uuid) {
      return collectionEls.find((el) => el.getAttribute("uuid") === uuid) ?? null;
    }
    for (let i = sorted.length - 1; i >= 0; i--) {
      let group = createFolderGroup(sorted[i], collectionEls);
      list2.prepend(group);
    }
    for (let c of getUngroupedCollections()) {
      let el = findEl(c.uuid);
      if (el) list2.appendChild(el);
    }
    observer?.observe(list2, { childList: true });
    applyCollectionColors();
    syncUnloadButtons();
  }
  function createFolderGroup(folder, collectionEls) {
    let group = document.createElement("li");
    group.className = GROUP_CLASS;
    let head = document.createElement("div");
    head.className = HEAD_CLASS;
    head.setAttribute("data-folder-uuid", folder.uuid);
    if (folder.folded) head.classList.add("folded");
    let arrow = document.createElement("i");
    arrow.className = "icon-open-state fa " + (folder.folded ? "fa-angle-right" : "fa-angle-down");
    head.appendChild(arrow);
    let label = document.createElement("label");
    label.textContent = folder.name;
    label.title = folder.name;
    head.appendChild(label);
    if (!folder.folded) {
      let addBtn = document.createElement("div");
      addBtn.className = "in_list_button";
      let addIcon = document.createElement("i");
      addIcon.className = "material-icons icon";
      addIcon.textContent = "add";
      addBtn.appendChild(addIcon);
      addBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        importAttachmentToFolder(folder.uuid);
      });
      addBtn.addEventListener("dblclick", (e) => e.stopPropagation());
      head.appendChild(addBtn);
    }
    let collections = folder.getCollections();
    let anyUnloaded = collections.some((c) => isUnloaded(c));
    let unloadBtn = document.createElement("div");
    unloadBtn.className = "in_list_button";
    let unloadIcon = document.createElement("i");
    unloadIcon.className = "material-icons icon";
    if (anyUnloaded) unloadIcon.classList.add("toggle_disabled");
    unloadIcon.textContent = anyUnloaded ? "download" : "eject";
    unloadBtn.appendChild(unloadIcon);
    unloadBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (anyUnloaded) {
        for (let c of collections) {
          if (isUnloaded(c)) reloadCollection(c);
        }
      } else {
        promptAndUnload(collections);
      }
    });
    unloadBtn.addEventListener("dblclick", (e) => e.stopPropagation());
    head.appendChild(unloadBtn);
    let loadedCollections = collections.filter((c) => !isUnloaded(c));
    let anyVisible = loadedCollections.some((c) => c.getVisibility());
    let visBtn = document.createElement("div");
    visBtn.className = "in_list_button";
    let visIcon = document.createElement("i");
    visIcon.className = "material-icons icon";
    if (loadedCollections.length === 0) {
      visIcon.classList.add("toggle_disabled");
      visIcon.textContent = "visibility_off";
    } else {
      visIcon.textContent = anyVisible ? "visibility" : "visibility_off";
      if (!anyVisible) visIcon.classList.add("toggle_disabled");
    }
    visBtn.appendChild(visIcon);
    visBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleCollectionChildVisibility(collections);
      let nowVisible = loadedCollections.some((c) => c.getVisibility());
      visIcon.textContent = nowVisible ? "visibility" : "visibility_off";
      visIcon.classList.toggle("toggle_disabled", !nowVisible);
    });
    visBtn.addEventListener("dblclick", (e) => e.stopPropagation());
    head.appendChild(visBtn);
    head.addEventListener("click", (e) => {
      e.stopPropagation();
      folder.toggle();
    });
    head.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      folder.showContextMenu(e);
    });
    head.addEventListener("dragover", (e) => {
      e.preventDefault();
      head.classList.add("drag_hover");
    });
    head.addEventListener("dragleave", () => head.classList.remove("drag_hover"));
    head.addEventListener("drop", (e) => {
      e.preventDefault();
      head.classList.remove("drag_hover");
      let uuid = e.dataTransfer?.getData("text/collection-uuid");
      let collection = uuid ? Collection.all.find((c) => c.uuid === uuid) : null;
      if (!collection) return;
      let collections2 = Collection.selected.includes(collection) && Collection.selected.length > 1 ? Collection.selected : [collection];
      setFolder(collections2, folder.uuid, "Move collection to folder");
    });
    group.appendChild(head);
    let childList = document.createElement("ul");
    childList.className = LIST_CLASS;
    if (folder.folded) childList.style.display = "none";
    for (let collection of folder.getCollections()) {
      let el = collectionEls.find((cel) => cel.getAttribute("uuid") === collection.uuid);
      if (!el) continue;
      el.setAttribute(MEMBER_ATTR, folder.uuid);
      childList.appendChild(el);
    }
    group.appendChild(childList);
    return group;
  }
  function setupCollectionDrag() {
    let panel = Panels.collections?.node;
    if (!panel) return;
    const dragHandler = (e) => {
      if (e.button !== 0) return;
      if (!isHytaleFormat()) return;
      let target = e.target;
      while (target && !target.classList?.contains("collection")) {
        if (target === panel) return;
        target = target.parentElement;
      }
      if (!target) return;
      let uuid = target.getAttribute("uuid");
      if (!uuid) return;
      let dragCollection = Collection.all.find((c) => c.uuid === uuid);
      if (!dragCollection) return;
      let dragCollections = Collection.selected.includes(dragCollection) && Collection.selected.length > 1 ? Collection.selected.slice() : [dragCollection];
      let startX = e.clientX, startY = e.clientY;
      let active = false;
      let helper = null;
      function onMove(e2) {
        let dx = e2.clientX - startX, dy = e2.clientY - startY;
        if (!active && Math.sqrt(dx * dx + dy * dy) > 6) {
          active = true;
          helper = document.createElement("div");
          helper.className = "hytale_collection_drag_helper";
          helper.textContent = dragCollections.length > 1 ? `${dragCollections.length} attachments` : dragCollections[0].name;
          document.body.appendChild(helper);
        }
        if (!active || !helper) return;
        e2.preventDefault();
        helper.style.left = `${e2.clientX}px`;
        helper.style.top = `${e2.clientY}px`;
        document.querySelectorAll(`.${HEAD_CLASS}`).forEach((el) => el.classList.remove("drag_hover"));
        let under = document.elementFromPoint(e2.clientX, e2.clientY)?.closest(`.${HEAD_CLASS}`);
        if (under) under.classList.add("drag_hover");
      }
      function onUp(e2) {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        helper?.remove();
        document.querySelectorAll(`.${HEAD_CLASS}`).forEach((el) => el.classList.remove("drag_hover"));
        if (!active) return;
        let folderHead = document.elementFromPoint(e2.clientX, e2.clientY)?.closest(`.${HEAD_CLASS}`);
        let targetUuid = folderHead?.getAttribute("data-folder-uuid") ?? "";
        let toMove = dragCollections.filter((c) => fc(c).folder !== targetUuid);
        if (toMove.length > 0) {
          setFolder(toMove, targetUuid, "Move collection to folder");
        }
      }
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    };
    panel.addEventListener("mousedown", dragHandler);
    return { delete() {
      panel?.removeEventListener("mousedown", dragHandler);
    } };
  }
  function setupCollectionFolders() {
    let folderProp = new Property(Collection, "string", "folder", { default: "", condition: { formats: FORMAT_IDS } });
    let foldersProp = new Property(ModelProject, "array", "collection_folders", { default: [], condition: { formats: FORMAT_IDS }, exposed: false });
    track(folderProp, foldersProp);
    let createAction = new Action("create_collection_folder", {
      name: "Create Set",
      icon: "create_new_folder",
      category: "collections",
      condition: { formats: FORMAT_IDS },
      click() {
        let folder = new CollectionFolder();
        setFolder(Collection.selected.slice(), folder.uuid, "Create set", () => folder.add());
      }
    });
    track(createAction);
    Panels.collections.toolbars[0].add(createAction);
    Panels.collections.menu.addAction(createAction);
    let moveMenu = {
      id: "move_to_folder",
      name: "Move to Set",
      icon: "drive_file_move",
      condition: { formats: FORMAT_IDS },
      children() {
        let items = [{
          icon: "block",
          name: "generic.none",
          click(ctx) {
            setFolder([ctx], "", "Remove collection from folder");
          }
        }];
        for (let folder of folders) {
          items.push({
            icon: "folder",
            name: folder.name,
            click(ctx) {
              setFolder([ctx], folder.uuid, "Move collection to folder");
            }
          });
        }
        return items;
      }
    };
    Collection.menu.addAction(moveMenu, "#settings");
    track({ delete() {
      Collection.menu.removeAction("move_to_folder");
    } });
    let reloadAndUpdate = () => {
      loadFromProject();
      scheduleUpdate();
    };
    let restoreFolders = (data) => {
      if (data) fp().collection_folders = data.map((folder) => ({ ...folder }));
      reloadAndUpdate();
    };
    let hookProject = Blockbench.on("select_project", reloadAndUpdate);
    let hookUnselect = Blockbench.on("unselect_project", () => {
      let list2 = Panels.collections?.node?.querySelector("#collections_list");
      if (list2) unwrapFolderDOM(list2);
    });
    let hookEdit = Blockbench.on("finished_edit", scheduleUpdate);
    let hookSelection = Blockbench.on("update_selection", scheduleUpdate);
    let hookMode = Blockbench.on("select_mode", scheduleUpdate);
    let hookUndo = Blockbench.on("undo", ({ entry }) => restoreFolders(entry?.folders_before));
    let hookRedo = Blockbench.on("redo", ({ entry }) => restoreFolders(entry?.folders_after));
    let listEl = Panels.collections?.node?.querySelector("#collections_list");
    if (listEl) {
      observer = new MutationObserver(scheduleUpdate);
      observer.observe(listEl, { childList: true });
    }
    let dragCleanup = setupCollectionDrag() ?? { delete() {
    } };
    let style = Blockbench.addCSS(`
        .${GROUP_CLASS} {
            padding-bottom: 4px;
        }
        .${HEAD_CLASS} {
            height: 32px;
            padding: 4px;
            padding-right: 8px;
            display: flex;
            gap: 5px;
            align-items: center;
            cursor: pointer;
        }
        .${HEAD_CLASS}:hover {
            color: var(--color-text);
        }
        .${HEAD_CLASS}.drag_hover {
            background: var(--color-accent);
            color: var(--color-accent_text);
        }
        .${HEAD_CLASS} > .icon-open-state {
            text-align: center;
            width: 21px;
            margin-top: 4px;
            flex-shrink: 0;
        }
        .${HEAD_CLASS} > label {
            flex: 1;
            overflow: hidden;
            white-space: nowrap;
            cursor: pointer;
        }
        .${HEAD_CLASS} > label + .in_list_button {
            margin-left: auto;
        }
        .${HEAD_CLASS}.folded > label {
            max-width: calc(60% - 50px);
            min-width: 30px;
        }
        .${LIST_CLASS} {
            margin-left: 14px;
            padding-left: 6px;
        }
        .hytale_collection_drag_helper {
            position: fixed; pointer-events: none; z-index: 1000;
            background: var(--color-accent); color: var(--color-accent_text);
            padding: 2px 8px; border-radius: 4px; font-size: 12px;
            transform: translate(10px, -50%);
        }
    `);
    loadFromProject();
    setTimeout(scheduleUpdate, 100);
    track(hookProject, hookUnselect, hookEdit, hookSelection, hookMode, hookUndo, hookRedo, style, dragCleanup, {
      delete() {
        observer?.disconnect();
        folders.length = 0;
        let list2 = Panels.collections?.node?.querySelector("#collections_list");
        if (list2) {
          list2.querySelectorAll(`.${GROUP_CLASS}`).forEach((group) => {
            let children = group.querySelectorAll("li.collection");
            children.forEach((el) => {
              el.removeAttribute(MEMBER_ATTR);
              list2.insertBefore(el, group);
            });
            group.remove();
          });
        }
      }
    });
  }

  // src/attachments/rebuild.ts
  function parseAttachmentJson(collection, json, path) {
    let held = detectHeld(json, path);
    setHeld(collection, held);
    let result = Codecs.blockymodel.parse(json, path, { attachment: collection.name, held });
    let new_groups = result.new_groups;
    let root_groups = new_groups.filter((group) => !new_groups.includes(group.parent));
    collection.extend({ children: root_groups.map((g) => g.uuid) }).add();
    assignCollectionScope(collection);
  }
  function transferNodeUuids(from, to) {
    let by_path = /* @__PURE__ */ new Map();
    let by_name = /* @__PURE__ */ new Map();
    let baseName = (node) => node.name.replace(/--C\d+$/, "");
    let collect = (nodes, path) => {
      for (let node of nodes ?? []) {
        let key = path + "/" + baseName(node);
        by_path.set(key, [...by_path.get(key) ?? [], node]);
        by_name.set(baseName(node), [...by_name.get(baseName(node)) ?? [], node]);
        collect(node.children, key);
      }
    };
    collect(from.nodes, "");
    let used = /* @__PURE__ */ new Set();
    let sameKind = (a, b) => !!a.shape?.settings?.isStaticBox == !!b.shape?.settings?.isStaticBox;
    let copy = (source, node) => {
      used.add(source);
      node.uuid = source.uuid;
      node.shapeUuid = source.shapeUuid;
      if (!node.shape) return;
      node.fileHidden = node.shape.visible == false;
      node.groupVisible = source.groupVisible ?? true;
      let shape_visible = source.shape?.visible != false;
      if (shape_visible == !!source.fileHidden) node.shape.visible = shape_visible;
    };
    let unmatched = [];
    let assign = (nodes, path) => {
      for (let node of nodes ?? []) {
        let key = path + "/" + baseName(node);
        let source = by_path.get(key)?.find((c) => !used.has(c) && sameKind(c, node));
        if (source) copy(source, node);
        else unmatched.push(node);
        assign(node.children, key);
      }
    };
    assign(to.nodes, "");
    for (let node of unmatched) {
      let candidates = by_name.get(baseName(node))?.filter((c) => !used.has(c) && sameKind(c, node));
      if (candidates?.length === 1) copy(candidates[0], node);
    }
  }
  function stashAnimators() {
    let stash = [];
    for (let animation of Animator.animations) {
      for (let uuid in animation.animators) stash.push([animation, uuid, animation.animators[uuid]]);
    }
    return stash;
  }
  function restoreAnimators(stash) {
    for (let [animation, uuid, animator] of stash) {
      if (!animation.animators[uuid] && OutlinerNode.uuids[uuid]) animation.animators[uuid] = animator;
    }
  }
  function rebuildWithDependents(collection, rebuild) {
    let animators = stashAnimators();
    let dependents = getAttachDependents(collection).filter((c) => !isUnloaded(c));
    let snapshots = dependents.map((c) => Codecs.blockymodel.compile({ attachment: c, raw: true, uuids: true }));
    for (let dependent of dependents.slice().reverse()) {
      for (let child of dependent.getChildren()) child.remove();
    }
    rebuild();
    dependents.forEach((dependent, i) => parseAttachmentJson(dependent, snapshots[i], dependent.export_path));
    restoreAnimators(animators);
    Canvas.updateAllFaces();
  }
  function reparseAttachment(collection, change, json) {
    if (isUnloaded(collection)) return change?.();
    rebuildWithDependents(collection, () => {
      json ??= Codecs.blockymodel.compile({ attachment: collection, raw: true, uuids: true });
      for (let child of collection.getChildren()) child.remove();
      change?.();
      parseAttachmentJson(collection, json, collection.export_path);
    });
  }

  // src/attachments/unload.ts
  var unloadedStates = /* @__PURE__ */ new Map();
  var UNLOADED_ATTR = "data-hytale-unloaded";
  function setUnloadedAttr(collection, unloaded) {
    let list2 = Panels.collections?.node?.querySelector("#collections_list");
    let el = list2?.querySelector(`[uuid="${collection.uuid}"]`);
    if (!el) return;
    if (unloaded) el.setAttribute(UNLOADED_ATTR, "");
    else el.removeAttribute(UNLOADED_ATTR);
  }
  function assignCollectionScope(collection) {
    let usedScopes = /* @__PURE__ */ new Set();
    for (let node of Group.all.concat(Outliner.elements)) {
      usedScopes.add(node.scope);
    }
    for (let c of Collection.all) usedScopes.add(c.scope);
    let scope = 1;
    while (usedScopes.has(scope)) scope++;
    for (let child of collection.getAllChildren()) {
      child.scope = scope;
    }
    collection.scope = scope;
  }
  function isUnloaded(collection) {
    return collection.unloaded === true;
  }
  function unloadCollection(collection) {
    if (isUnloaded(collection)) return;
    if (collection.export_codec !== "blockymodel") return;
    let savedState = collection.saved;
    let json = Codecs.blockymodel.compile({ attachment: collection, raw: true, uuids: true });
    let animators = stashAnimators();
    let texturePaths = [];
    let primaryTexturePath = "";
    let primaryUuid = collection.texture || "";
    if (primaryUuid) {
      let pt = Texture.all.find((t) => t.uuid === primaryUuid);
      if (pt) primaryTexturePath = resolveTexturePath(pt);
    }
    let tg = TextureGroup.all.find((t) => t.name === collection.name);
    if (tg) {
      let textures = Texture.all.filter((t) => t.group === tg.uuid);
      texturePaths = textures.map((t) => resolveTexturePath(t)).filter(Boolean);
      textures.forEach((t) => t.remove(true));
      tg.remove();
    }
    rebuildWithDependents(collection, () => {
      for (let child of collection.getAllChildren()) {
        if (child instanceof Group) child.remove();
        else child.remove();
      }
      collection.extend({ children: [] });
    });
    unloadedStates.set(collection.uuid, { json, animators, texturePaths, primaryTexturePath });
    let uc = collection;
    uc.unloaded = true;
    uc.unloaded_texture_paths = JSON.stringify(texturePaths);
    uc.unloaded_primary_path = primaryTexturePath;
    unwatchCollection(collection);
    setUnloadedAttr(collection, true);
    Canvas.updateAllFaces();
    collection.saved = savedState;
    scheduleUpdate();
  }
  function reloadCollection(collection) {
    if (!isUnloaded(collection)) return;
    let savedState = collection.saved;
    let state = unloadedStates.get(collection.uuid);
    let path = collection.export_path;
    let fs = requireNativeModule("fs");
    let json;
    let useFile = path && fs.existsSync(path);
    if (useFile) {
      json = autoParseJSON(fs.readFileSync(path, "utf-8"));
      if (state) transferNodeUuids(state.json, json);
    } else if (state) {
      json = state.json;
    } else {
      return;
    }
    rebuildWithDependents(collection, () => parseAttachmentJson(collection, json, path || ""));
    if (state) restoreAnimators(state.animators);
    let uc = collection;
    let texturePaths = state?.texturePaths ?? [];
    if (texturePaths.length === 0 && uc.unloaded_texture_paths) {
      try {
        texturePaths = JSON.parse(uc.unloaded_texture_paths);
      } catch {
      }
    }
    if (useFile) {
      let dirname = PathModule.dirname(path);
      for (let tp of discoverTexturePaths(dirname, PathModule.basename(path, PathModule.extname(path)))) {
        if (!texturePaths.includes(tp)) texturePaths.push(tp);
      }
    }
    let primaryTexturePath = state?.primaryTexturePath || uc.unloaded_primary_path || "";
    let tg = new TextureGroup({ name: collection.name });
    tg.folded = true;
    tg.add();
    let allTextures = [];
    for (let tp of texturePaths) {
      let existing = Texture.all.find((t) => t.path === tp);
      if (existing && existing.group && existing.group !== tg.uuid) {
        if (fs.existsSync(tp)) {
          let tex = new Texture().fromPath(tp).add(false, true);
          tex.group = tg.uuid;
          allTextures.push(tex);
        }
      } else if (existing) {
        existing.group = tg.uuid;
        allTextures.push(existing);
      } else if (fs.existsSync(tp)) {
        let tex = new Texture().fromPath(tp).add(false, true);
        tex.group = tg.uuid;
        allTextures.push(tex);
      }
    }
    if (primaryTexturePath) {
      let primary = allTextures.find((t) => t.path === primaryTexturePath);
      if (primary) collection.texture = primary.uuid;
    } else if (allTextures.length > 0) {
      let primary = allTextures.find((t) => t.name.startsWith(collection.name)) ?? allTextures[0];
      collection.texture = primary.uuid;
    }
    uc.unloaded = false;
    uc.unloaded_texture_paths = "";
    uc.unloaded_primary_path = "";
    unloadedStates.delete(collection.uuid);
    watchCollection(collection);
    setUnloadedAttr(collection, false);
    Canvas.updateAllFaces();
    collection.saved = savedState;
    scheduleUpdate();
  }
  async function promptAndUnload(collections) {
    let toUnload = collections.filter((c) => !isUnloaded(c) && c.export_codec === "blockymodel");
    if (toUnload.length === 0) return true;
    let unsaved = toUnload.filter((c) => c.saved === false);
    if (unsaved.length > 0) {
      let message = unsaved.length === 1 ? `"${unsaved[0].name}" has unsaved changes.` : `${unsaved.length} attachments have unsaved changes:
${unsaved.map((c) => `\u2022 ${c.name}`).join("\n")}`;
      let result = await new Promise((resolve) => {
        Blockbench.showMessageBox({
          title: "Unsaved Attachment Changes",
          message,
          icon: "warning",
          buttons: ["dialog.save", "dialog.discard", "dialog.cancel"],
          confirm: 0,
          cancel: 2
        }, resolve);
      });
      if (result === 2) return false;
      if (result === 0) {
        for (let c of unsaved) {
          await Codecs.blockymodel.writeCollection(c);
        }
      }
    }
    for (let c of toUnload) unloadCollection(c);
    for (let c of unsaved) c.saved = true;
    return true;
  }
  async function toggleCollectionLoaded(collection) {
    if (isUnloaded(collection)) {
      reloadCollection(collection);
    } else {
      await promptAndUnload([collection]);
    }
  }
  function toggleCollectionChildVisibility(collections) {
    let loaded = collections.filter((c) => !isUnloaded(c));
    if (!loaded.length) return;
    let allHidden = loaded.every((c) => !c.getVisibility());
    let allElements = [];
    for (let child of getAllChildrenOf(loaded)) {
      if (!("visibility" in child) || typeof child.visibility !== "boolean") continue;
      child.visibility = allHidden;
      if (child instanceof OutlinerElement) allElements.push(child);
    }
    Canvas.updateView({ elements: allElements, element_aspects: { visibility: true } });
  }
  function syncUnloadButtons() {
    if (!isHytaleFormat()) return;
    let list2 = Panels.collections?.node?.querySelector("#collections_list");
    if (!list2) return;
    for (let collection of Collection.all) {
      let el = list2.querySelector(`[uuid="${collection.uuid}"]`);
      if (!el) continue;
      let unloaded = isUnloaded(collection);
      el.toggleAttribute(UNLOADED_ATTR, unloaded);
      if (collection.export_codec !== "blockymodel") continue;
      if (el.style.getPropertyValue("--color-scope") !== "transparent") el.style.setProperty("--color-scope", "transparent", "important");
      let existing = el.querySelector(".hytale_unload_btn");
      if (existing) {
        let icon2 = existing.querySelector("i");
        let name = unloaded ? "download" : "eject";
        if (icon2.textContent !== name) icon2.textContent = name;
        continue;
      }
      let visBtn = el.querySelector(":scope > .in_list_button:last-child");
      if (!visBtn) continue;
      let btn = document.createElement("div");
      btn.className = "in_list_button hytale_unload_btn";
      let icon = document.createElement("i");
      icon.className = "material-icons icon";
      icon.textContent = unloaded ? "download" : "eject";
      btn.appendChild(icon);
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleCollectionLoaded(collection);
      });
      btn.addEventListener("dblclick", (e) => e.stopPropagation());
      visBtn.insertAdjacentElement("beforebegin", btn);
    }
  }
  function setupUnload() {
    let unloadedProp = new Property(Collection, "boolean", "unloaded", {
      default: false,
      condition: { formats: FORMAT_IDS }
    });
    let texPathsProp = new Property(Collection, "string", "unloaded_texture_paths", {
      default: "",
      condition: { formats: FORMAT_IDS }
    });
    let primaryPathProp = new Property(Collection, "string", "unloaded_primary_path", {
      default: "",
      condition: { formats: FORMAT_IDS }
    });
    track(unloadedProp, texPathsProp, primaryPathProp);
    let originalToggle = Collection.prototype.toggleVisibility;
    Collection.prototype.toggleVisibility = function(event) {
      if (!isHytaleFormat() || this.export_codec !== "blockymodel") {
        return originalToggle.call(this, event);
      }
      if (isUnloaded(this)) {
        reloadCollection(this);
        return;
      }
      toggleCollectionChildVisibility([this]);
    };
    track({ delete() {
      Collection.prototype.toggleVisibility = originalToggle;
    } });
    let style = Blockbench.addCSS(`
        #collections_list li.collection[${UNLOADED_ATTR}] {
            opacity: 0.45;
        }
        #collections_list li.collection[${UNLOADED_ATTR}] > .in_list_button:last-child {
            display: none;
        }
        #collections_list .hytale_unload_btn {
            cursor: pointer;
        }
    `);
    track(style);
    function unloadAllOnOpen() {
      if (!isHytaleFormat()) return;
      for (let collection of Collection.all) {
        if (collection.export_codec === "blockymodel" && !isUnloaded(collection)) {
          unloadCollection(collection);
        }
      }
      for (let folder of CollectionFolder.all) {
        if (!folder.folded) {
          folder.folded = true;
        }
      }
      scheduleUpdate();
    }
    let hookOpen = Blockbench.on("load_project", unloadAllOnOpen);
    let hookEdit = Blockbench.on("finished_edit", syncUnloadButtons);
    let hookSelection = Blockbench.on("update_selection", syncUnloadButtons);
    let hookProject = Blockbench.on("select_project", syncUnloadButtons);
    setTimeout(syncUnloadButtons, 150);
    track(hookOpen, hookEdit, hookSelection, hookProject, {
      delete() {
        unloadedStates.clear();
        let list2 = Panels.collections?.node?.querySelector("#collections_list");
        if (list2) {
          list2.querySelectorAll(`[${UNLOADED_ATTR}]`).forEach((el) => el.removeAttribute(UNLOADED_ATTR));
          list2.querySelectorAll(".hytale_unload_btn").forEach((el) => el.remove());
          list2.querySelectorAll("li.collection").forEach((el) => el.style.removeProperty("--color-scope"));
        }
      }
    });
  }

  // src/attachments/attach_to.ts
  function getAttachments() {
    return Collection.all.filter((c) => c.export_codec === "blockymodel");
  }
  function getAttachmentRoots() {
    let roots = /* @__PURE__ */ new Map();
    for (let collection of getAttachments()) {
      for (let uuid of collection.children) {
        if (!roots.has(uuid)) roots.set(uuid, collection);
      }
    }
    return roots;
  }
  var scopedRoots;
  var scopedOwners = /* @__PURE__ */ new Map();
  var scopedHasPlain = false;
  function withOwnershipScope(fn) {
    if (scopedRoots !== void 0) return fn();
    scopedRoots = null;
    try {
      return fn();
    } finally {
      scopedRoots = void 0;
      scopedOwners.clear();
    }
  }
  function getScopedRootOwner(node, roots) {
    if (scopedOwners.has(node)) return scopedOwners.get(node);
    let parent = node.parent;
    let owner = roots.get(node.uuid) ?? (parent instanceof OutlinerNode ? getScopedRootOwner(parent, roots) : void 0);
    scopedOwners.set(node, owner);
    return owner;
  }
  function getOwningAttachment(node) {
    if (scopedRoots !== void 0) {
      if (!scopedRoots) {
        scopedRoots = getAttachmentRoots();
        scopedHasPlain = Collection.all.some((c) => c.export_codec !== "blockymodel");
      }
      let owner2 = getScopedRootOwner(node, scopedRoots);
      if (owner2) return owner2;
      return node.parent === "root" ? getScopeOwner(node) : void 0;
    }
    let chain = [];
    for (let current = node; current instanceof OutlinerNode; current = current.parent) {
      chain.push(current.uuid);
    }
    let owner;
    let nearest = chain.length;
    for (let collection of Collection.all) {
      for (let uuid of collection.children) {
        let level = chain.indexOf(uuid);
        if (level != -1 && level < nearest && collection.export_codec === "blockymodel") {
          nearest = level;
          owner = collection;
        }
      }
      if (nearest == 0) break;
    }
    if (owner) return owner;
    if (node.parent === "root") return getScopeOwner(node);
  }
  function getScopeOwner(node) {
    if (!node.scope) return;
    return Collection.all.find((c) => c.export_codec === "blockymodel" && c.scope == node.scope);
  }
  function getAttachmentOwners() {
    let roots = getAttachmentRoots();
    let owners = /* @__PURE__ */ new Map();
    let visit = (node, inherited) => {
      let owner = roots.get(node.uuid) ?? inherited;
      if (owner) owners.set(node, owner);
      if (node instanceof Group) {
        for (let child of node.children) visit(child, owner);
      }
    };
    for (let node of Outliner.root) {
      visit(node, void 0);
      let scope_owner = !owners.has(node) && getScopeOwner(node);
      if (scope_owner) owners.set(node, scope_owner);
    }
    return owners;
  }
  function isAttachment(collection) {
    return isHytaleFormat() && collection.export_codec === "blockymodel";
  }
  function getAllChildrenOf(collections) {
    let attachments = new Set(collections.filter(isAttachment));
    let nodes = [];
    if (attachments.size) {
      let owners = getAttachmentOwners();
      nodes = Outliner.nodes.filter((node) => attachments.has(owners.get(node)));
    }
    for (let collection of collections) {
      if (!attachments.has(collection)) nodes.push(...collection.getAllChildren());
    }
    return nodes;
  }
  function findCollectionOf(node) {
    if (!isHytaleFormat()) return Collection.all.find((c) => c.contains(node));
    let owner = getOwningAttachment(node);
    if (scopedRoots && !scopedHasPlain) return owner;
    for (let collection of Collection.all) {
      if (collection === owner) return collection;
      if (collection.export_codec !== "blockymodel" && collection.contains(node)) return collection;
    }
  }
  function getAttachParent(collection) {
    let uuid = collection.attach_to;
    return uuid ? Collection.all.find((c) => c.uuid === uuid) : void 0;
  }
  function getAttachChain(collection) {
    let chain = [];
    let parent = collection && getAttachParent(collection);
    while (parent && parent !== collection && !chain.includes(parent)) {
      chain.unshift(parent);
      parent = getAttachParent(parent);
    }
    return chain;
  }
  function getAttachDependents(collection) {
    let dependents = [];
    let queue = [collection];
    while (queue.length) {
      let current = queue.shift();
      for (let child of Collection.all) {
        if (child === collection || dependents.includes(child) || getAttachParent(child) !== current) continue;
        dependents.push(child);
        queue.push(child);
      }
    }
    return dependents;
  }
  function applyAttachParents(records) {
    for (let [uuid, parent_uuid] of records) {
      let collection = Collection.all.find((c) => c.uuid === uuid);
      if (!collection || collection.attach_to === parent_uuid) continue;
      reparseAttachment(collection, () => {
        collection.attach_to = parent_uuid;
      });
    }
  }
  function setAttachParents(changes, message = "Change attachment parent") {
    changes = changes.filter(([collection, parent]) => getAttachParent(collection) !== parent);
    if (!changes.length) return;
    let before = changes.map(([collection]) => [collection.uuid, collection.attach_to ?? ""]);
    let after = changes.map(([collection, parent]) => [collection.uuid, parent?.uuid ?? ""]);
    applyAttachParents(after);
    pushReloadUndo(before, after, message, applyAttachParents);
  }
  function releaseDependents(removed) {
    let changes = [];
    for (let collection of Collection.all) {
      if (removed.includes(collection)) continue;
      let parent = getAttachParent(collection);
      if (!parent || !removed.includes(parent)) continue;
      while (parent && removed.includes(parent)) parent = getAttachParent(parent);
      changes.push([collection, parent]);
    }
    setAttachParents(changes, "Release attached attachments");
  }
  function setupAttachTo() {
    let attach_to_property = new Property(Collection, "string", "attach_to", {
      default: "",
      condition: { formats: FORMAT_IDS }
    });
    track(attach_to_property);
    let original_contains = Collection.prototype.contains;
    let original_get_children = Collection.prototype.getChildren;
    let original_get_all_children = Collection.prototype.getAllChildren;
    Collection.prototype.contains = function(node) {
      if (!isAttachment(this)) return original_contains.call(this, node);
      return getOwningAttachment(node) === this;
    };
    Collection.prototype.getChildren = function() {
      if (!isAttachment(this)) return original_get_children.call(this);
      return this.children.map((uuid) => OutlinerNode.uuids[uuid]).filter(Boolean);
    };
    Collection.prototype.getAllChildren = function() {
      if (!isAttachment(this)) return original_get_all_children.call(this);
      let owners = getAttachmentOwners();
      return Outliner.nodes.filter((node) => owners.get(node) === this);
    };
    track({
      delete() {
        Collection.prototype.contains = original_contains;
        Collection.prototype.getChildren = original_get_children;
        Collection.prototype.getAllChildren = original_get_all_children;
      }
    });
    let attach_to_menu = {
      id: "hytale_attach_to",
      name: "Attach To",
      icon: "link",
      condition: () => Collection.selected.length == 1 && Collection.selected[0].export_codec === "blockymodel" && !isUnloaded(Collection.selected[0]),
      children() {
        let collection = Collection.selected[0];
        let current = getAttachParent(collection);
        let excluded = [collection, ...getAttachDependents(collection)];
        let entry = (name, target) => ({
          name,
          icon: current === target ? "radio_button_checked" : "radio_button_unchecked",
          click: () => setAttachParents([[collection, target]])
        });
        let items = [entry("Main Model", void 0)];
        for (let candidate of getAttachments()) {
          if (excluded.includes(candidate)) continue;
          items.push(entry(candidate.name, candidate));
        }
        return items;
      }
    };
    Collection.menu.addAction(attach_to_menu, "#settings");
    track({
      delete() {
        Collection.menu.removeAction("hytale_attach_to");
      }
    });
  }

  // src/attachments/texture.ts
  function cloneTexture(tex) {
    let copy = tex.getSaveCopy();
    delete copy.path;
    delete copy.uuid;
    let cloned = new Texture(copy);
    cloned.convertToInternal(tex.getDataURL());
    cloned.load();
    let sourcePath = tex.path || tex.source_path;
    if (sourcePath) cloned.source_path = sourcePath;
    return cloned;
  }
  function resolveTexturePath(tex) {
    if (tex.path) return tex.path;
    if (tex.source_path) return tex.source_path;
    let source = Texture.all.find((s) => s.name === tex.name && s.path && s.uuid !== tex.uuid);
    return source?.path || "";
  }
  function isAttachmentTextureGroup(groupUuid) {
    let tg = TextureGroup.all.find((tg2) => tg2.uuid === groupUuid);
    if (!tg) return false;
    return Collection.all.some((c) => c.name === tg.name && c.export_codec === "blockymodel");
  }
  function processAttachmentTextures(attachmentName, newTextures, fileName = attachmentName) {
    let textureGroup = new TextureGroup({ name: attachmentName });
    textureGroup.folded = true;
    textureGroup.add();
    if (newTextures.length === 0) return "";
    for (let i = 0; i < newTextures.length; i++) {
      let tex = newTextures[i];
      if (tex.group && tex.group !== textureGroup.uuid) {
        let cloned = cloneTexture(tex);
        cloned.add(false);
        tex = cloned;
        newTextures[i] = cloned;
      }
      tex.group = textureGroup.uuid;
      updateUVSize(tex);
    }
    let texture = newTextures.find((t) => t.name.startsWith(fileName)) ?? newTextures[0];
    return texture.uuid;
  }
  function setupAttachmentTextures() {
    let textureProperty = new Property(Collection, "string", "texture", {
      condition: { formats: FORMAT_IDS }
    });
    track(textureProperty);
    let textureMemo;
    let scoped = (fn) => {
      if (textureMemo) return fn();
      textureMemo = /* @__PURE__ */ new Map();
      try {
        return withOwnershipScope(fn);
      } finally {
        textureMemo = void 0;
      }
    };
    let originalGetTexture = CubeFace.prototype.getTexture;
    CubeFace.prototype.getTexture = function(...args) {
      if (isHytaleFormat()) {
        let collection = findCollectionOf(this.cube);
        if (collection && "texture" in collection) {
          if (!collection.texture) return null;
          let texture = textureMemo?.get(collection.texture);
          if (texture === void 0) {
            texture = Texture.all.find((t) => t.uuid == collection.texture) ?? null;
            textureMemo?.set(collection.texture, texture);
          }
          return texture;
        }
        if (this.texture == null) return null;
        return Texture.getDefault();
      }
      return originalGetTexture.call(this, ...args);
    };
    track({
      delete() {
        CubeFace.prototype.getTexture = originalGetTexture;
      }
    });
    let uvVue = UVEditor.vue;
    let originalRender = uvVue._render;
    uvVue._render = function() {
      return scoped(() => originalRender.call(this));
    };
    let scopedHandlers = /* @__PURE__ */ new WeakMap();
    let scopeHandler = (handler) => {
      let wrapped = scopedHandlers.get(handler);
      if (!wrapped) {
        wrapped = (event) => {
          let remove = window.removeEventListeners;
          window.removeEventListeners = (el, events, func, option) => remove(el, events, scopedHandlers.get(func) ?? func, option);
          try {
            scoped(() => handler(event));
          } finally {
            window.removeEventListeners = remove;
          }
        };
        scopedHandlers.set(handler, wrapped);
      }
      return wrapped;
    };
    let originalPointerDown = uvVue.onPointerDown;
    uvVue.onPointerDown = function(event) {
      if (!isHytaleFormat()) return originalPointerDown.call(this, event);
      let add = window.addEventListeners;
      window.addEventListeners = (el, events, func, option) => add(el, events, scopeHandler(func), option);
      try {
        return originalPointerDown.call(this, event);
      } finally {
        window.addEventListeners = add;
      }
    };
    track({
      delete() {
        uvVue._render = originalRender;
        uvVue.onPointerDown = originalPointerDown;
      }
    });
    let isDedupRemove = false;
    let originalFromPath = Texture.prototype.fromPath;
    Texture.prototype.fromPath = function(...args) {
      if (isHytaleFormat()) {
        isDedupRemove = true;
        try {
          return originalFromPath.apply(this, args);
        } finally {
          isDedupRemove = false;
        }
      }
      return originalFromPath.apply(this, args);
    };
    track({
      delete() {
        Texture.prototype.fromPath = originalFromPath;
      }
    });
    let originalRemove = Texture.prototype.remove;
    Texture.prototype.remove = function(...args) {
      if (isDedupRemove && this.group && isAttachmentTextureGroup(this.group)) {
        return;
      }
      return originalRemove.apply(this, args);
    };
    track({
      delete() {
        Texture.prototype.remove = originalRemove;
      }
    });
    let originalAdd = Texture.prototype.add;
    Texture.prototype.add = function(...args) {
      if (isHytaleFormat() && this.path) {
        let savedPath = this.path;
        this.path = "";
        let result = originalAdd.apply(this, args);
        this.path = savedPath;
        return result;
      }
      return originalAdd.apply(this, args);
    };
    track({
      delete() {
        Texture.prototype.add = originalAdd;
      }
    });
    let assignTexture = {
      id: "set_texture",
      name: "menu.cube.texture",
      icon: "collections",
      condition: { formats: FORMAT_IDS },
      children(context) {
        function applyTexture(textureValue, undoMessage) {
          Undo.initEdit({ collections: Collection.selected });
          for (let collection of Collection.selected) {
            collection.texture = textureValue;
          }
          Undo.finishEdit(undoMessage);
          Canvas.updateAllFaces();
        }
        let arr = [
          {
            icon: "crop_square",
            name: Format.single_texture_default ? "menu.cube.texture.default" : "menu.cube.texture.blank",
            click() {
              applyTexture("", "Unassign texture from collection");
            }
          }
        ];
        Texture.all.forEach((t) => {
          arr.push({
            name: t.name,
            icon: t.img,
            marked: t.uuid == context.texture,
            click() {
              applyTexture(t.uuid, "Apply texture to collection");
            }
          });
        });
        return arr;
      }
    };
    Collection.menu.addAction(assignTexture);
    track({
      delete() {
        Collection.menu.removeAction("set_texture");
      }
    });
    let cloneKeybind = new KeybindItem("hytale_clone_texture_modifier", {
      name: "Duplicate Texture on Drop",
      description: "Hold this key while dropping a texture to duplicate it instead of moving",
      keybind: new Keybind({ key: 18 }),
      category: "textures"
    });
    track(cloneKeybind);
    let cloneModifierHeld = false;
    function onCloneKeyDown(e) {
      let kb = cloneKeybind.keybind;
      if (e.keyCode === kb.key || e.key === "Alt" && (kb.key === 18 || kb.alt)) {
        cloneModifierHeld = true;
      }
    }
    function onCloneKeyUp(e) {
      let kb = cloneKeybind.keybind;
      if (e.keyCode === kb.key || e.key === "Alt" && (kb.key === 18 || kb.alt)) {
        cloneModifierHeld = false;
      }
    }
    document.addEventListener("keydown", onCloneKeyDown, true);
    document.addEventListener("keyup", onCloneKeyUp, true);
    track({ delete() {
      document.removeEventListener("keydown", onCloneKeyDown, true);
      document.removeEventListener("keyup", onCloneKeyUp, true);
    } });
    let pendingCloneFixups = [];
    let finishEditListener = Blockbench.on("finish_edit", (event) => {
      try {
        if (!isHytaleFormat() || !cloneModifierHeld) return;
        let aspects = event.aspects;
        let beforeSave = Undo.current_save;
        if (!beforeSave?.textures || !aspects?.textures) return;
        let clones = [];
        for (let tex of aspects.textures) {
          let saved = beforeSave.textures[tex.uuid];
          if (!saved) continue;
          let oldGroup = saved.group;
          if (!oldGroup || oldGroup === tex.group) continue;
          if (!isAttachmentTextureGroup(oldGroup)) continue;
          let targetGroup = tex.group;
          tex.group = oldGroup;
          let cloned = cloneTexture(tex);
          cloned.group = targetGroup;
          cloned.add(false);
          clones.push(cloned);
          pendingCloneFixups.push(cloned);
        }
        if (clones.length) {
          aspects.textures.push(...clones);
          Canvas.updateLayeredTextures();
        }
      } catch (e) {
        console.error("[Hytale] texture clone error:", e);
      }
    });
    track(finishEditListener);
    let finishedEditListener = Blockbench.on("finished_edit", (event) => {
      if (!isHytaleFormat()) return;
      for (let clone of pendingCloneFixups) {
        if (Texture.all.includes(clone)) {
          clone.saved = true;
        }
      }
      pendingCloneFixups.length = 0;
      let aspects = event.aspects;
      if (!aspects?.textures) return;
      for (let tex of aspects.textures) {
        if (!tex.group || !isAttachmentTextureGroup(tex.group)) continue;
        let tg = TextureGroup.all.find((tg2) => tg2.uuid === tex.group);
        if (!tg) continue;
        let collection = Collection.all.find((c) => c.name === tg.name && c.export_codec === "blockymodel");
        if (!collection || collection.texture) continue;
        collection.texture = tex.uuid;
        Canvas.updateAllFaces();
      }
    });
    track(finishedEditListener);
  }

  // src/attachments/rename.ts
  function getUniqueAttachmentName(name, path, self) {
    let taken = (candidate) => Collection.all.some((c) => c !== self && c.export_codec === "blockymodel" && c.name === candidate);
    if (!taken(name)) return name;
    let folder = path ? PathModule.basename(PathModule.dirname(path)) : "";
    if (folder && !taken(`${folder} ${name}`)) return `${folder} ${name}`;
    let i = 2;
    while (taken(`${name} (${i})`)) i++;
    return `${name} (${i})`;
  }
  function setupAttachmentRename() {
    let listener = Blockbench.on("edit_collection_properties", ({ collection }) => {
      if (!isHytaleFormat() || collection.export_codec !== "blockymodel") return;
      collection.name = getUniqueAttachmentName(collection.name, void 0, collection);
      let prefix = collection.name + ":";
      let stale = collection.getChildren().filter((node) => {
        return node instanceof Group && node.name.includes(":") && !node.name.startsWith(prefix);
      });
      if (!stale.length) return;
      let old_name = stale[0].name.replace(/:[^:]*$/, "");
      let texture_group = TextureGroup.all.find((tg) => tg.name === old_name);
      let save = Undo.current_save;
      if (save) {
        save.aspects.groups = [...save.aspects.groups ?? [], ...stale];
        save.groups = [...save.groups ?? [], ...stale.map((group) => {
          let copy = group.getChildlessCopy();
          copy.uuid = group.uuid;
          return copy;
        })];
        if (texture_group) {
          save.aspects.texture_groups = [...save.aspects.texture_groups ?? [], texture_group];
          save.texture_groups = { ...save.texture_groups ?? {}, [texture_group.uuid]: texture_group.getUndoCopy() };
        }
      }
      for (let group of stale) {
        group.name = prefix + group.name.replace(/^.+:/, "");
      }
      if (texture_group) texture_group.name = collection.name;
    });
    track(listener);
  }

  // src/attachments/import.ts
  var reload_all_attachments;
  function importFiles(files, folderUuid) {
    for (let file of files) {
      if (Collection.all.some((c) => c.export_path === file.path)) {
        Blockbench.showQuickMessage(`Attachment "${file.name}" is already imported`, 2e3);
        continue;
      }
      let json = autoParseJSON(file.content);
      let attachment_name = file.name.replace(/\.\w+$/, "");
      let name = getUniqueAttachmentName(attachment_name, file.path);
      let held = detectHeld(json, file.path);
      let content = Codecs.blockymodel.parse(json, file.path, { attachment: name, held });
      let new_groups = content.new_groups;
      let root_groups = new_groups.filter((group) => !new_groups.includes(group.parent));
      let collection = new Collection({
        name,
        children: root_groups.map((g) => g.uuid),
        export_codec: "blockymodel",
        visibility: true
      }).add();
      collection.export_path = file.path;
      setHeld(collection, held);
      assignCollectionScope(collection);
      if (folderUuid) collection.folder = folderUuid;
      let texturesToProcess = content.new_textures;
      if (texturesToProcess.length === 0) {
        let dirname = PathModule.dirname(file.path);
        let texturePaths = discoverTexturePaths(dirname, attachment_name);
        for (let texPath of texturePaths) {
          let tex = new Texture().fromPath(texPath).add(false);
          texturesToProcess.push(tex);
        }
      }
      let textureUuid = processAttachmentTextures(name, texturesToProcess, attachment_name);
      if (textureUuid) {
        collection.texture = textureUuid;
      }
      Canvas.updateAllFaces();
      watchCollection(collection);
    }
  }
  function importAttachmentToFolder(folderUuid) {
    Filesystem.importFile({
      extensions: ["blockymodel"],
      type: "Blockymodel",
      multiple: true,
      startpath: Project.export_path.replace(/[\\\/]\w+.\w+$/, "") + osfs + "Attachments"
    }, (files) => importFiles(files, folderUuid));
  }
  function reloadAttachment(collection) {
    if (isUnloaded(collection)) return;
    let path = collection.export_path;
    if (!path) return;
    let fs = requireNativeModule("fs");
    if (!fs.existsSync(path)) return;
    let beforeJson = Codecs.blockymodel.compile({ attachment: collection, raw: true, uuids: true });
    let fileJson = autoParseJSON(fs.readFileSync(path, "utf-8"));
    transferNodeUuids(beforeJson, fileJson);
    let uuid = collection.uuid;
    let restore = (json) => {
      let target = Collection.all.find((c) => c.uuid === uuid);
      if (target) reparseAttachment(target, void 0, json);
    };
    restore(fileJson);
    let afterJson = Codecs.blockymodel.compile({ attachment: collection, raw: true, uuids: true });
    pushReloadUndo(beforeJson, afterJson, "Reload attachment", restore);
    Canvas.updateAllFaces();
  }
  function setupImport() {
    let import_as_attachment = new Action("import_as_hytale_attachment", {
      name: "Import Attachment",
      icon: "fa-hat-cowboy",
      condition: { formats: FORMAT_IDS },
      click() {
        Filesystem.importFile({
          extensions: ["blockymodel"],
          type: "Blockymodel",
          multiple: true,
          startpath: Project.export_path.replace(/[\\\/]\w+.\w+$/, "") + osfs + "Attachments"
        }, (files) => importFiles(files));
      }
    });
    track(import_as_attachment);
    let toolbar = Panels.collections.toolbars[0];
    toolbar.add(import_as_attachment);
    MenuBar.menus.file.addAction(import_as_attachment, "import");
    let reload_attachment_action = new Action("reload_hytale_attachment", {
      name: "Reload Attachment",
      icon: "refresh",
      condition: () => Collection.selected.length && Modes.edit && isHytaleFormat(),
      click() {
        for (let collection of Collection.selected) {
          reloadAttachment(collection);
        }
      }
    });
    Collection.menu.addAction(reload_attachment_action, 10);
    track(reload_attachment_action);
    reload_all_attachments = new Action("reload_all_hytale_attachments", {
      name: "Reload All Attachments",
      icon: "sync",
      condition: { formats: FORMAT_IDS },
      click() {
        for (let collection of Collection.all.filter((c) => c.export_path && !isUnloaded(c))) {
          reloadAttachment(collection);
        }
      }
    });
    track(reload_all_attachments);
    toolbar.add(reload_all_attachments);
  }

  // src/attachments/watcher.ts
  var POLL_INTERVAL = 1500;
  var watchedCollections = /* @__PURE__ */ new Map();
  var watchedProjects = /* @__PURE__ */ new Map();
  var pendingRefresh = /* @__PURE__ */ new Set();
  var setting;
  var pollTimer = null;
  function getMtime(path) {
    let fs = requireNativeModule("fs");
    if (!fs.existsSync(path)) return null;
    let stat = fs.statSync(path);
    return stat.mtimeMs ?? new Date(stat.mtime).getTime();
  }
  function pollChanges() {
    for (let project of ModelProject.all) {
      for (let collection of project.collections) {
        if (!collection.export_path || collection.export_codec !== "blockymodel") continue;
        let lastMtime2 = watchedCollections.get(collection.uuid);
        if (lastMtime2 === void 0) continue;
        let mtime2 = getMtime(collection.export_path);
        if (mtime2 === null || mtime2 <= lastMtime2) continue;
        watchedCollections.set(collection.uuid, mtime2);
        let key2 = collection.export_path + ":" + project.uuid;
        if (pendingRefresh.delete(key2)) continue;
        promptCollectionReload(collection);
      }
      if (!project.export_path || !FORMAT_IDS.includes(project.format?.id)) continue;
      let lastMtime = watchedProjects.get(project.uuid);
      if (lastMtime === void 0) continue;
      let mtime = getMtime(project.export_path);
      if (mtime === null || mtime <= lastMtime) continue;
      watchedProjects.set(project.uuid, mtime);
      let key = project.export_path + ":" + project.uuid;
      if (pendingRefresh.delete(key)) continue;
      promptProjectReload(project);
    }
  }
  function startPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(pollChanges, POLL_INTERVAL);
  }
  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }
  function promptCollectionReload(collection) {
    let project = ModelProject.all.find((p) => p.collections.includes(collection));
    if (project && Project !== project) {
      project.whenNextOpen(() => promptCollectionReload(collection));
      return;
    }
    Blockbench.showMessageBox({
      title: "Attachment Changed",
      message: `"${collection.name}" was modified on disk. Reload it?`,
      buttons: ["Reload", "Ignore"]
    }, (choice) => {
      if (choice === 0) {
        reloadAttachment(collection);
      }
    });
  }
  function promptProjectReload(project) {
    if (Project !== project) {
      project.whenNextOpen(() => promptProjectReload(project));
      return;
    }
    Blockbench.showMessageBox({
      title: "Model Changed",
      message: `"${project.getDisplayName()}" was modified on disk. Reload it?`,
      buttons: ["Reload", "Ignore"]
    }, (choice) => {
      if (choice === 0) {
        reloadProject(project);
      }
    });
  }
  function pushReloadUndo(beforeJson, afterJson, message, restore) {
    let entry = {
      before: { load: () => restore(beforeJson) },
      post: { load: () => restore(afterJson) },
      action: message,
      type: "edit",
      time: Date.now()
    };
    if (Undo.history.length > Undo.index) Undo.history.length = Undo.index;
    Undo.history.push(entry);
    if (Undo.history.length > settings.undo_limit.value) Undo.history.shift();
    Undo.index = Undo.history.length;
    Project.saved = false;
    Blockbench.dispatchEvent("finished_edit", { aspects: {}, message });
  }
  function reloadProject(project) {
    let path = project.export_path;
    if (!path) return;
    let fs = requireNativeModule("fs");
    if (!fs.existsSync(path)) return;
    project.select();
    let beforeJson = Codecs.blockymodel.compile({ raw: true });
    for (let node of [...Outliner.root]) {
      if (node instanceof OutlinerNode) node.remove();
    }
    let afterJson = autoParseJSON(fs.readFileSync(path, "utf-8"));
    Codecs.blockymodel.parse(afterJson, path);
    pushReloadUndo(beforeJson, afterJson, "Reload project", (json) => {
      for (let node of [...Outliner.root]) {
        if (node instanceof OutlinerNode) node.remove();
      }
      Codecs.blockymodel.parse(json, path);
      Canvas.updateAll();
    });
    Canvas.updateAll();
  }
  function markSelfWrite(path) {
    if (!Project) return;
    pendingRefresh.add(path + ":" + Project.uuid);
  }
  function syncWatchers() {
    if (!setting?.value) {
      watchedCollections.clear();
      watchedProjects.clear();
      stopPolling();
      return;
    }
    let activeCollectionUuids = /* @__PURE__ */ new Set();
    let activeProjectUuids = /* @__PURE__ */ new Set();
    for (let project of ModelProject.all) {
      for (let collection of project.collections) {
        if (collection.export_path && collection.export_codec === "blockymodel") {
          activeCollectionUuids.add(collection.uuid);
          if (!watchedCollections.has(collection.uuid)) {
            let mtime = getMtime(collection.export_path);
            if (mtime !== null) watchedCollections.set(collection.uuid, mtime);
          }
        }
      }
      if (project.export_path && FORMAT_IDS.includes(project.format?.id)) {
        activeProjectUuids.add(project.uuid);
        if (!watchedProjects.has(project.uuid)) {
          let mtime = getMtime(project.export_path);
          if (mtime !== null) watchedProjects.set(project.uuid, mtime);
        }
      }
    }
    for (let [uuid] of watchedCollections) {
      if (!activeCollectionUuids.has(uuid)) watchedCollections.delete(uuid);
    }
    for (let [uuid] of watchedProjects) {
      if (!activeProjectUuids.has(uuid)) watchedProjects.delete(uuid);
    }
    if (watchedCollections.size > 0 || watchedProjects.size > 0) {
      startPolling();
    } else {
      stopPolling();
    }
  }
  function watchCollection(collection) {
    if (!setting?.value) return;
    let mtime = getMtime(collection.export_path);
    if (mtime !== null) watchedCollections.set(collection.uuid, mtime);
    startPolling();
  }
  function unwatchCollection(collection) {
    watchedCollections.delete(collection.uuid);
    if (watchedCollections.size === 0 && watchedProjects.size === 0) stopPolling();
  }
  function setupAttachmentWatcher() {
    setting = new Setting("watch_attachment_files", {
      name: "Watch Attachment Files",
      category: "edit",
      description: "Watch attachment files on disk for external changes and prompt to reload when modified.",
      type: "toggle",
      value: false,
      onChange() {
        syncWatchers();
      }
    });
    track(setting);
    let onSelectProject = Blockbench.on("select_project", syncWatchers);
    track(onSelectProject);
    let onFinishedEdit = Blockbench.on("finished_edit", syncWatchers);
    track(onFinishedEdit);
    track({
      delete() {
        watchedCollections.clear();
        watchedProjects.clear();
        stopPolling();
      }
    });
  }

  // src/attachments/attachment_list.ts
  function compileAttachmentList(model, modelDir) {
    let relative = (path) => PathModule.relative(modelDir, path).replace(/\\/g, "/");
    let attachments = [];
    for (let c of Collection.all) {
      if (c.export_codec !== "blockymodel" || !c.export_path) continue;
      let texPaths = [];
      let primaryTex = "";
      if (isUnloaded(c)) {
        if (c.unloaded_texture_paths) {
          try {
            let absPaths = JSON.parse(c.unloaded_texture_paths);
            texPaths = absPaths.map(relative).filter(Boolean);
          } catch {
          }
        }
        if (c.unloaded_primary_path) primaryTex = relative(c.unloaded_primary_path);
      } else {
        let tg = TextureGroup.all.find((t) => t.name === c.name);
        if (tg) {
          texPaths = Texture.all.filter((t) => t.group === tg.uuid).map((t) => {
            let p2 = resolveTexturePath(t);
            return p2 ? relative(p2) : "";
          }).filter(Boolean);
        }
        let tex = c.texture && Texture.all.find((t) => t.uuid === c.texture);
        let p = tex && resolveTexturePath(tex);
        if (p) primaryTex = relative(p);
      }
      let parentPath = getAttachParent(c)?.export_path;
      attachments.push({
        name: c.name,
        path: relative(c.export_path),
        textures: texPaths,
        primaryTexture: primaryTex,
        folder: c.folder || void 0,
        color: c.color != null && c.color >= 0 ? c.color : void 0,
        unloaded: isUnloaded(c) || void 0,
        // By path: names may change and need not be unique in older projects
        attachTo: parentPath ? relative(parentPath) : void 0
      });
    }
    if (attachments.length) model.attachments = attachments;
    let folders2 = CollectionFolder.all.map((f) => f.getSaveCopy());
    if (folders2.length) model.attachmentFolders = folders2;
  }
  function loadAttachmentList(model, modelDir) {
    let fs = requireNativeModule("fs");
    let resolve = (path) => PathModule.resolve(modelDir, path);
    let attachments = model.attachments ?? [];
    for (let fd of model.attachmentFolders ?? []) {
      fd.folded = true;
      new CollectionFolder(fd).add();
    }
    for (let att of attachments) {
      let absPath = resolve(att.path);
      if (Collection.all.some((c) => c.export_path === absPath)) continue;
      let collection = new Collection({
        name: getUniqueAttachmentName(att.name, absPath),
        children: [],
        export_codec: "blockymodel",
        visibility: true
      }).add();
      collection.export_path = absPath;
      collection.unloaded = true;
      assignCollectionScope(collection);
      if (att.folder) collection.folder = att.folder;
      if (att.color != null && att.color >= 0) collection.color = att.color;
      collection.unloaded_texture_paths = JSON.stringify(att.textures.map(resolve));
      if (att.primaryTexture) collection.unloaded_primary_path = resolve(att.primaryTexture);
      if (!fs.existsSync(absPath)) {
        Blockbench.showQuickMessage(`Attachment "${att.name}" not found at ${att.path}`, 3e3);
      }
      try {
        setHeld(collection, detectHeld(autoParseJSON(fs.readFileSync(absPath, "utf-8"), false), absPath));
      } catch {
      }
    }
    let findByPath = (rel) => Collection.all.find((c) => c.export_path === resolve(rel));
    for (let att of attachments) {
      let parent = att.attachTo && findByPath(att.attachTo);
      let collection = findByPath(att.path);
      if (parent && collection) collection.attach_to = parent.uuid;
    }
  }

  // src/blockymodel.ts
  function discoverTexturePaths(dirname, modelName) {
    let fs = requireNativeModule("fs");
    let paths = [];
    let dirFiles = fs.readdirSync(dirname);
    for (let fileName of dirFiles) {
      if (fileName.match(/\.png$/i) && (fileName.startsWith(modelName) || fileName == "Texture.png")) {
        paths.push(PathModule.join(dirname, fileName));
      }
    }
    let texturesFolderPath = PathModule.join(dirname, `${modelName}_Textures`);
    if (fs.existsSync(texturesFolderPath) && fs.statSync(texturesFolderPath).isDirectory()) {
      let folderFiles = fs.readdirSync(texturesFolderPath);
      for (let fileName of folderFiles) {
        if (fileName.match(/\.png$/i)) {
          paths.push(PathModule.join(texturesFolderPath, fileName));
        }
      }
    }
    return [...new Set(paths)];
  }
  function loadTexturesFromPaths(paths, preferredName) {
    const textures = [];
    for (let texturePath of paths) {
      let texture = Texture.all.find((t) => t.path == texturePath);
      if (!texture) {
        texture = new Texture().fromPath(texturePath).add(false, true);
      }
      textures.push(texture);
    }
    if (textures.length > 0) {
      let primary = preferredName && textures.find((t) => t.name.startsWith(preferredName)) || textures[0];
      if (!Texture.all.find((t) => t.use_as_default)) {
        primary.use_as_default = true;
      }
    }
    return textures;
  }
  function promptForTextures(dirname) {
    Blockbench.showMessageBox({
      title: "Import Textures",
      message: "No textures were found for this model. How would you like to import textures?",
      buttons: ["Select Files", "Select Folder", "Skip"]
    }, (choice) => {
      let project = Project;
      if (choice === 2 || !project) return;
      if (choice === 0) {
        Blockbench.import({
          resource_id: "texture",
          extensions: ["png"],
          type: "PNG Textures",
          multiple: true,
          readtype: "image",
          startpath: dirname
        }, (files) => {
          if (Project !== project || files.length === 0) return;
          let paths = files.map((f) => f.path).filter((p) => !!p);
          loadTexturesFromPaths(paths);
        });
      } else if (choice === 1) {
        let folderPath = Blockbench.pickDirectory({
          title: "Select Texture Folder",
          startpath: dirname,
          resource_id: "texture"
        });
        if (folderPath && Project === project) {
          let fs = requireNativeModule("fs");
          let files = fs.readdirSync(folderPath);
          let pngFiles = files.filter((f) => f.match(/\.png$/i));
          if (pngFiles.length === 0) {
            Blockbench.showQuickMessage("No PNG files found in selected folder");
            return;
          }
          let paths = pngFiles.map((f) => PathModule.join(folderPath, f));
          loadTexturesFromPaths(paths);
        }
      }
    });
  }
  function setupBlockymodelCodec() {
    let codec = new Codec("blockymodel", {
      name: "Hytale Blockymodel",
      extension: "blockymodel",
      remember: true,
      support_partial_export: true,
      load_filter: {
        type: "json",
        extensions: ["blockymodel"]
      },
      load(model, file, args = {}) {
        let path_segments = file.path && file.path.split(/[\\\/]/);
        let format = this.format;
        if (model.format) {
          if (model.format == "prop") {
            format = Formats.hytale_prop;
          }
        } else {
          if (path_segments && path_segments.includes("Blocks")) {
            format = Formats.hytale_prop;
          }
        }
        if (!args.import_to_current_project) {
          setupProject(format);
        }
        if (path_segments && isApp && this.remember && !file.no_file) {
          path_segments[path_segments.length - 1] = path_segments.last().split(".")[0];
          Project.name = path_segments.findLast((p) => p != "Model" && p != "Models" && p != "Attachments") ?? "Model";
          Project.export_path = file.path;
        }
        this.parse(model, file.path, args);
        if (file.path && isApp && this.remember && !file.no_file) {
          addRecentProject({
            name: Project.name,
            path: Project.export_path,
            icon: Format.icon
          });
          let project = Project;
          setTimeout(() => {
            if (Project == project) updateRecentProjectThumbnail();
          }, 500);
        }
        Settings.updateSettingsInProfiles();
      },
      // MARK: Compile
      compile(options = {}) {
        let model = {
          nodes: [],
          format: Format.id == "hytale_prop" ? "prop" : "character",
          lod: "auto"
        };
        let node_id = 1;
        const owners = getAttachmentOwners();
        let formatVector = (input) => {
          return new oneLiner({
            x: input[0],
            y: input[1],
            z: input[2]
          });
        };
        let fileVisible = (node) => options.uuids || !options.attachment ? !!node.visibility : !node.file_hidden;
        function turnNodeIntoBox(node, cube, original_element) {
          let size = cube.size();
          let stretch = cube.stretch.slice();
          let offset = [
            Math.lerp(cube.from[0], cube.to[0], 0.5) - original_element.origin[0],
            Math.lerp(cube.from[1], cube.to[1], 0.5) - original_element.origin[1],
            Math.lerp(cube.from[2], cube.to[2], 0.5) - original_element.origin[2]
          ];
          node.shape.type = "box";
          node.shape.settings.size = formatVector(size);
          node.shape.offset = formatVector(offset);
          if (cubeIsQuad(cube)) {
            node.shape.type = "quad";
            let used_face = Object.keys(cube.faces).find((fkey) => cube.faces[fkey].texture != null);
            let normal = "+Z";
            switch (used_face) {
              case "west":
                normal = "-X";
                break;
              case "east":
                normal = "+X";
                break;
              case "down":
                normal = "-Y";
                break;
              case "up":
                normal = "+Y";
                break;
              case "north":
                normal = "-Z";
                break;
              case "south":
                normal = "+Z";
                break;
            }
            node.shape.settings.normal = normal;
            delete node.shape.settings.size.z;
            if (normal.endsWith("X")) {
              node.shape.settings.size.x = size[2];
            } else if (normal.endsWith("Y")) {
              node.shape.settings.size.y = size[2];
            }
          }
          node.shape.stretch = formatVector(stretch);
          node.shape.visible = fileVisible(cube);
          node.shape.doubleSided = cube.double_sided == true;
          node.shape.shadingMode = cube.shading_mode;
          node.shape.unwrapMode = "custom";
          if (cube == original_element) {
            node.shape.settings.isStaticBox = true;
          } else if (options.uuids) {
            node.shapeUuid = cube.uuid;
            node.fileHidden = cube.file_hidden;
          }
          const BBToHytaleDirection = {
            north: "back",
            south: "front",
            west: "left",
            east: "right",
            up: "top",
            down: "bottom"
          };
          for (let fkey in cube.faces) {
            let face = cube.faces[fkey];
            if (face.texture == null) continue;
            let direction = BBToHytaleDirection[fkey];
            if (node.shape.type == "quad") direction = "front";
            let [u1, v1, u2, v2] = face.uv;
            let rotation = face.rotation;
            let offset2, mirror_x, mirror_y;
            switch (rotation) {
              case 90:
                offset2 = [u1, v2];
                mirror_x = v1 < v2;
                mirror_y = u1 < u2;
                break;
              case 180:
                offset2 = [u2, v2];
                mirror_x = u1 > u2;
                mirror_y = v1 > v2;
                break;
              case 270:
                offset2 = [u2, v1];
                mirror_x = v1 < v2;
                mirror_y = u1 < u2;
                break;
              default:
                rotation = 0;
                offset2 = [u1, v1];
                mirror_x = u1 > u2;
                mirror_y = v1 > v2;
                break;
            }
            let layout_face = {
              offset: new oneLiner({ x: Math.round(offset2[0]), y: Math.round(offset2[1]) }),
              mirror: new oneLiner({ x: mirror_x, y: mirror_y }),
              angle: rotation
            };
            if ("uv_lock" in face && face.uv_lock) {
              layout_face.lockUVs = true;
            }
            if ("transparent" in face && face.transparent) {
              layout_face.transparent = true;
            }
            node.shape.textureLayout[direction] = layout_face;
          }
        }
        function getNodeOffset(group) {
          let cube = getMainShape(group);
          if (cube) {
            let center_pos = cube.from.slice().V3_add(cube.to).V3_divide(2, 2, 2);
            center_pos.V3_subtract(group.origin);
            return center_pos;
          } else {
            return group.original_offset;
          }
        }
        function isAttachedPiece(group) {
          return !!options.attachment && !isHeld(options.attachment) && isGamePiece(group) && group.parent instanceof Group && owners.get(group.parent) !== options.attachment;
        }
        function isHeldRoot(group) {
          return !!options.attachment && isHeld(options.attachment) && options.attachment.children.includes(group.uuid);
        }
        function getFileParent(group) {
          let parent = OutlinerNode.uuids[group.file_parent];
          if (!options.attachment || !(parent instanceof Group) || parent === group.parent) return;
          if (owners.get(parent) !== options.attachment) return;
          for (let node = parent; node instanceof Group; node = node.parent) {
            if (!node.export || node === group) return;
          }
          return parent;
        }
        function getPiecesFiledUnder(group) {
          return Group.all.filter((g) => getFileParent(g) === group);
        }
        function compileNode(element, name = element.name) {
          if (!element.export) return void 0;
          if (owners.get(element) !== options.attachment) return void 0;
          let attached_piece = element instanceof Group && isAttachedPiece(element);
          let filed_piece = element instanceof Group && !!getFileParent(element);
          let held_root = element instanceof Group && isHeldRoot(element);
          let rotation = attached_piece || filed_piece || held_root ? element.original_rotation ?? element.rotation : element.rotation;
          let euler = Reusable.euler1.set(
            Math.degToRad(rotation[0]),
            Math.degToRad(rotation[1]),
            Math.degToRad(rotation[2]),
            element.scene_object.rotation.order
          );
          let quaternion = Reusable.quat1.setFromEuler(euler);
          let orientation = new oneLiner({
            x: quaternion.x,
            y: quaternion.y,
            z: quaternion.z,
            w: quaternion.w
          });
          let origin = element.origin.slice();
          let offset = element instanceof Group ? getNodeOffset(element) : [0, 0, 0];
          if (element.parent instanceof Group) {
            origin.V3_subtract(element.parent.origin);
            let parent_offset = getNodeOffset(element.parent);
            if (parent_offset && !isAttachedPiece(element.parent)) {
              origin.V3_subtract(parent_offset);
            }
          }
          let original_position = element.original_position;
          if (original_position && (filed_piece || held_root || attached_piece && original_position.some((v) => v))) {
            origin = original_position.slice();
          }
          let node = {
            id: node_id.toString(),
            name: name.replace(/^.+:/, ""),
            position: formatVector(origin),
            orientation,
            shape: {
              type: "none",
              offset: formatVector(offset),
              stretch: formatVector(element.original_stretch ?? [1, 1, 1]),
              settings: {
                isPiece: element instanceof Group && element.is_piece || false
              },
              textureLayout: {},
              unwrapMode: "custom",
              visible: fileVisible(element),
              doubleSided: false,
              shadingMode: "flat"
            }
          };
          node_id++;
          if (options.uuids) {
            node.uuid = element.uuid;
            node.fileHidden = element.file_hidden;
            if (element instanceof Group) node.groupVisible = element.visibility;
          }
          if (element instanceof Cube) {
            turnNodeIntoBox(node, element, element);
          } else if ("children" in element) {
            let shape_count = 0;
            let child_cube_count = 0;
            for (let child of element.children ?? []) {
              if (!child.export) continue;
              let result;
              if (qualifiesAsMainShape(child) && shape_count == 0) {
                turnNodeIntoBox(node, child, element);
                shape_count++;
              } else if (child instanceof Cube) {
                child_cube_count++;
                result = compileNode(child, child.name + "--C" + child_cube_count);
              } else if (child instanceof Group) {
                result = compileNode(child);
              }
              if (result) {
                if (!node.children) node.children = [];
                node.children.push(result);
              }
            }
            for (let piece of getPiecesFiledUnder(element)) {
              let result = compileNode(piece);
              if (!result) continue;
              if (!node.children) node.children = [];
              node.children.push(result);
            }
          }
          return node;
        }
        let nodes = Outliner.root.filter((node) => node instanceof Group || node instanceof Cube);
        if (options.attachment instanceof Collection) {
          let collection = options.attachment;
          let in_collection = collection.getChildren();
          nodes = in_collection.filter((g) => g instanceof Group && !getFileParent(g));
        }
        for (let node of nodes) {
          let compiled = compileNode(node);
          if (compiled) model.nodes.push(compiled);
        }
        if (!options.attachment && Project.export_path) {
          compileAttachmentList(model, PathModule.dirname(Project.export_path));
        }
        if (options.raw) {
          return model;
        } else {
          return compileJSON(model, Config.json_compile_options);
        }
      },
      // MARK: Parse
      parse(model, path, args = {}) {
        function parseVector(vec, fallback = [0, 0, 0]) {
          if (!vec) return fallback;
          return Object.values(vec).slice(0, 3);
        }
        const new_groups = [];
        const existing_groups = Group.all.slice();
        const attach_targets = /* @__PURE__ */ new Map();
        if (args.attachment) {
          let register = (group, name) => {
            if (!isGamePiece(group) || !attach_targets.has(name)) attach_targets.set(name, group);
          };
          let own_collection = Collection.all.find((c) => c.export_codec == "blockymodel" && c.name == args.attachment);
          let owners = getAttachmentOwners();
          for (let group of existing_groups) {
            if (!owners.has(group)) register(group, group.name);
          }
          for (let collection of getAttachChain(own_collection)) {
            for (let group of existing_groups) {
              if (owners.get(group) !== collection) continue;
              if (isGamePiece(group) && group.parent instanceof Group && owners.get(group.parent) !== collection) continue;
              register(group, group.name.replace(/^.+:/, ""));
            }
          }
        }
        const takeUuid = (uuid) => uuid && !OutlinerNode.uuids[uuid] ? uuid : void 0;
        let held;
        let first_root = model.nodes[0];
        if (args.attachment && args.held && first_root) {
          let o = first_root.orientation;
          let orientation = new THREE.Quaternion(o.x, o.y, o.z, o.w).normalize();
          let position = new THREE.Vector3(...parseVector(first_root.position));
          if (first_root.shape?.type == "none") {
            position.add(new THREE.Vector3(...parseVector(first_root.shape.offset)).applyQuaternion(orientation));
          }
          held = {
            bone: attach_targets.get(isPieceNode(first_root) ? first_root.name : "R-Attachment") ?? existing_groups.find((g) => g.parent == "root" && !getOwningAttachment(g)),
            inverse: orientation.invert(),
            position
          };
        }
        function parseNode(node, parent_node, parent_group = "root", parent_offset) {
          let held_root = !!held && !parent_node;
          let file_parent = parent_group;
          let attachment_node;
          if (args.attachment && !held && isPieceNode(node)) {
            attachment_node = attach_targets.get(node.name);
          }
          if (attachment_node) {
            parent_group = attachment_node;
            parent_node = null;
          }
          let quaternion = new THREE.Quaternion();
          quaternion.set(node.orientation.x, node.orientation.y, node.orientation.z, node.orientation.w);
          let rotation_euler = new THREE.Euler().setFromQuaternion(quaternion.normalize(), "ZYX");
          let name = node.name;
          let offset = node.shape?.offset ? parseVector(node.shape?.offset) : [0, 0, 0];
          let origin = parseVector(node.position);
          let original_position;
          let rotation = [
            Math.roundTo(Math.radToDeg(rotation_euler.x), 3),
            Math.roundTo(Math.radToDeg(rotation_euler.y), 3),
            Math.roundTo(Math.radToDeg(rotation_euler.z), 3)
          ];
          let original_rotation;
          if (attachment_node) {
            original_position = origin;
            original_rotation = rotation;
            origin = getBoneAnchor(attachment_node);
            rotation = [0, 0, 0];
          } else if (held_root && held) {
            original_position = origin;
            original_rotation = rotation;
            let euler = new THREE.Euler().setFromQuaternion(held.inverse.clone().multiply(quaternion), "ZYX");
            rotation = [euler.x, euler.y, euler.z].map((v) => Math.roundTo(Math.radToDeg(v), 3));
            origin = new THREE.Vector3(...origin).sub(held.position).applyQuaternion(held.inverse).toArray();
            if (held.bone) {
              origin.V3_add(getBoneAnchor(held.bone));
              parent_group = held.bone;
            }
          } else if (parent_offset && parent_group instanceof Group) {
            origin.V3_add(parent_offset);
            origin.V3_add(parent_group.origin);
          }
          let group = null;
          if (!node.shape?.settings?.isStaticBox) {
            group = new Group({
              name,
              autouv: 1,
              origin,
              rotation,
              // In-game a hidden node only hides its own shape, so attachments keep its children visible
              visibility: node.groupVisible ?? (!!args.attachment || node.shape?.visible != false)
            }, takeUuid(node.uuid));
            new_groups.push(group);
            group.addTo(parent_group);
            if (!parent_node && args.attachment) {
              group.name = args.attachment + ":" + group.name;
              group.color = 1;
            }
            group.init();
            let custom_data = {
              is_piece: node.shape?.settings?.isPiece ?? false,
              file_hidden: node.fileHidden ?? node.shape?.visible == false,
              original_position,
              original_offset: offset,
              // Unused in-game on shapeless nodes, but kept so files round-trip
              original_stretch: node.shape?.type == "none" ? parseVector(node.shape.stretch, [1, 1, 1]) : void 0,
              original_rotation,
              file_parent: attachment_node && file_parent instanceof Group ? file_parent.uuid : ""
            };
            group.extend(custom_data);
          } else {
            name = name.replace(/--C\d+$/, "");
          }
          if (node.shape.type != "none") {
            let switchIndices = function(arr, i1, i2) {
              temp = arr[i1];
              arr[i1] = arr[i2];
              arr[i2] = temp;
            }, resetFace = function(face_name) {
              cube.faces[face_name].texture = null;
              cube.faces[face_name].uv = [0, 0, 0, 0];
            };
            let size = parseVector(node.shape.settings.size);
            let stretch = parseVector(node.shape.stretch, [1, 1, 1]);
            if (node.shape.type == "quad") {
              let axis = node.shape.settings.normal?.substring(1) ?? "Z";
              if (axis == "X") {
                size = [0, size[1], size[0]];
              } else if (axis == "Y") {
                size.splice("XYZ".indexOf(axis), 0, 0);
              } else if (axis == "Z") {
                size[2] = 0;
              }
            }
            let cube = new Cube({
              name,
              autouv: 1,
              box_uv: false,
              visibility: node.shape.visible != false,
              rotation: [0, 0, 0],
              stretch,
              from: [
                -size[0] / 2 + origin[0] + offset[0],
                -size[1] / 2 + origin[1] + offset[1],
                -size[2] / 2 + origin[2] + offset[2]
              ],
              to: [
                size[0] / 2 + origin[0] + offset[0],
                size[1] / 2 + origin[1] + offset[1],
                size[2] / 2 + origin[2] + offset[2]
              ]
            }, takeUuid(group ? node.shapeUuid : node.uuid));
            cube.extend({ file_hidden: node.fileHidden ?? node.shape.visible == false });
            if (group) {
              group.color = cube.color;
              cube.origin.V3_set(
                Math.lerp(cube.from[0], cube.to[0], 0.5),
                Math.lerp(cube.from[1], cube.to[1], 0.5),
                Math.lerp(cube.from[2], cube.to[2], 0.5)
              );
            } else {
              cube.extend({
                origin,
                rotation
              });
            }
            cube.extend({
              // @ts-ignore
              shading_mode: node.shape.shadingMode,
              double_sided: node.shape.doubleSided
            });
            let temp;
            let HytaleDirection;
            ((HytaleDirection2) => {
              HytaleDirection2["back"] = "back";
              HytaleDirection2["front"] = "front";
              HytaleDirection2["left"] = "left";
              HytaleDirection2["right"] = "right";
              HytaleDirection2["top"] = "top";
              HytaleDirection2["bottom"] = "bottom";
            })(HytaleDirection || (HytaleDirection = {}));
            const HytaleToBBDirection = {
              back: "north",
              front: "south",
              left: "west",
              right: "east",
              top: "up",
              bottom: "down"
            };
            const normal_faces = {
              "-X": "west",
              "+X": "east",
              "-Y": "down",
              "+Y": "up",
              "-Z": "north",
              "+Z": "south"
            };
            if (node.shape.settings.size) {
              let parseUVVector = function(vec, fallback = [0, 0]) {
                if (!vec) return fallback;
                return Object.values(vec).slice(0, 2);
              };
              let normal_face = node.shape.type == "quad" && normal_faces[node.shape.settings.normal];
              for (let key in HytaleDirection) {
                let face_name = HytaleToBBDirection[key];
                let uv_source = node.shape.textureLayout[key];
                if (normal_face == face_name) {
                  if (face_name != "south") resetFace("south");
                  uv_source = node.shape.textureLayout["front"];
                }
                if (!uv_source) {
                  resetFace(face_name);
                  continue;
                }
                let uv_offset = parseUVVector(uv_source.offset);
                let uv_size = [
                  size[0],
                  size[1]
                ];
                let uv_mirror = [
                  uv_source.mirror.x ? -1 : 1,
                  uv_source.mirror.y ? -1 : 1
                ];
                let uv_rotation = uv_source.angle;
                switch (key) {
                  case "left": {
                    uv_size[0] = size[2];
                    break;
                  }
                  case "right": {
                    uv_size[0] = size[2];
                    break;
                  }
                  case "top": {
                    uv_size[1] = size[2];
                    break;
                  }
                  case "bottom": {
                    uv_size[1] = size[2];
                    break;
                  }
                }
                let result = [0, 0, 0, 0];
                switch (uv_rotation) {
                  case 90: {
                    switchIndices(uv_size, 0, 1);
                    switchIndices(uv_mirror, 0, 1);
                    uv_mirror[0] *= -1;
                    result = [
                      uv_offset[0],
                      uv_offset[1] + uv_size[1] * uv_mirror[1],
                      uv_offset[0] + uv_size[0] * uv_mirror[0],
                      uv_offset[1]
                    ];
                    break;
                  }
                  case 270: {
                    switchIndices(uv_size, 0, 1);
                    switchIndices(uv_mirror, 0, 1);
                    uv_mirror[1] *= -1;
                    result = [
                      uv_offset[0] + uv_size[0] * uv_mirror[0],
                      uv_offset[1],
                      uv_offset[0],
                      uv_offset[1] + uv_size[1] * uv_mirror[1]
                    ];
                    break;
                  }
                  case 180: {
                    uv_mirror[0] *= -1;
                    uv_mirror[1] *= -1;
                    result = [
                      uv_offset[0] + uv_size[0] * uv_mirror[0],
                      uv_offset[1] + uv_size[1] * uv_mirror[1],
                      uv_offset[0],
                      uv_offset[1]
                    ];
                    break;
                  }
                  case 0: {
                    result = [
                      uv_offset[0],
                      uv_offset[1],
                      uv_offset[0] + uv_size[0] * uv_mirror[0],
                      uv_offset[1] + uv_size[1] * uv_mirror[1]
                    ];
                    break;
                  }
                }
                cube.faces[face_name].rotation = uv_rotation;
                cube.faces[face_name].uv = result;
                cube.faces[face_name].uv_lock = uv_source.lockUVs == true;
                cube.faces[face_name].transparent = uv_source.transparent == true;
              }
            }
            cube.addTo(group || parent_group).init();
          }
          if (node.children?.length && group instanceof Group) {
            if (attachment_node) {
              offset = [0, 0, 0];
            }
            for (let child of node.children) {
              parseNode(child, node, group, offset);
            }
          }
        }
        for (let node of model.nodes) {
          parseNode(node, null);
        }
        let new_textures = [];
        if (isApp && path) {
          let project = Project;
          let dirname = PathModule.dirname(path);
          let model_file_name = pathToName(path, false);
          let fs = requireNativeModule("fs");
          let texture_paths = discoverTexturePaths(dirname, model_file_name);
          if (texture_paths.length > 0 && !args.attachment) {
            new_textures = loadTexturesFromPaths(texture_paths, Project.name);
          } else if (texture_paths.length > 0) {
            let new_paths = texture_paths.filter((p) => !Texture.all.find((t) => t.path == p));
            new_textures = loadTexturesFromPaths(new_paths);
          }
          if (new_textures.length === 0 && !args.attachment) {
            setTimeout(() => {
              if (Project !== project) return;
              promptForTextures(dirname);
            }, 100);
          }
          if (!args?.attachment && settings.auto_load_hytale_animations.value) {
            let listener = Blockbench.on("select_mode", ({ mode }) => {
              if (mode.id != "animate" || project != Project) return;
              listener.delete();
              let anim_path = PathModule.resolve(dirname, "../Animations/");
              try {
                let anim_folders = fs.existsSync(anim_path) ? fs.readdirSync(anim_path) : [];
                for (let folder of anim_folders) {
                  if (folder.includes(".")) continue;
                  let path2 = PathModule.resolve(anim_path, folder);
                  let anim_files = fs.readdirSync(path2);
                  for (let file_name of anim_files) {
                    if (file_name.match(/\.blockyanim$/i)) {
                      let file_path = PathModule.resolve(path2, file_name);
                      let content = fs.readFileSync(file_path, "utf-8");
                      let json = autoParseJSON(content);
                      parseAnimationFile({ name: file_name, path: file_path }, json);
                    }
                  }
                }
              } catch (err) {
                console.error(err);
              }
            });
          }
        }
        if (!args.attachment && model.attachments && isApp && path) {
          loadAttachmentList(model, PathModule.dirname(path));
        }
        return { new_groups, new_textures };
      },
      // MARK: Other
      async export(options) {
        if (Object.keys(this.export_options).length) {
          let result = await this.promptExportOptions();
          if (result === null) return;
        }
        Blockbench.export({
          resource_id: "model",
          type: this.name,
          extensions: [this.extension],
          name: this.fileName(),
          startpath: this.startPath(),
          content: this.compile(options),
          custom_writer: isApp ? (a, b) => this.write(a, b) : null
        }, (path) => this.afterDownload(path));
      },
      async exportCollection(collection) {
        if (isUnloaded(collection)) return;
        this.context = collection;
        if (collection.export_path) markSelfWrite(collection.export_path);
        await this.export({ attachment: collection });
        if ("saved" in collection) collection.saved = true;
        this.context = null;
      },
      async writeCollection(collection) {
        if (isUnloaded(collection)) return;
        this.context = collection;
        if (collection.export_path) markSelfWrite(collection.export_path);
        this.write(this.compile({ attachment: collection }), collection.export_path);
        if ("saved" in collection) collection.saved = true;
        this.context = null;
      }
    });
    let export_action = new Action("export_blockymodel", {
      name: "Export Hytale Blockymodel",
      description: "Export a blockymodel file",
      icon: "icon-format_hytale",
      category: "file",
      condition: { formats: FORMAT_IDS },
      click: function() {
        codec.export();
      }
    });
    codec.export_action = export_action;
    track(codec, export_action);
    MenuBar.menus.file.addAction(export_action, "export.1");
    let hook = Blockbench.on("quick_save_model", () => {
      if (FORMAT_IDS.includes(Format.id) == false) return;
      if (Project.export_path) markSelfWrite(Project.export_path);
      for (let collection of Collection.all) {
        if (collection.export_codec != codec.id) continue;
        if (isUnloaded(collection)) continue;
        codec.writeCollection(collection);
      }
    });
    track(hook);
    return codec;
  }

  // src/formats.ts
  var FORMAT_IDS = [
    "hytale_character",
    "hytale_prop"
  ];
  function setupFormats() {
    let codec = setupBlockymodelCodec();
    let common = {
      category: "hytale",
      target: "Hytale",
      codec,
      forward_direction: "+z",
      single_texture_default: true,
      animation_files: true,
      animation_grouping: "custom",
      animation_mode: true,
      bone_rig: true,
      centered_grid: true,
      box_uv: false,
      optional_box_uv: true,
      box_uv_float_size: true,
      integer_size: true,
      uv_rotation: true,
      rotate_cubes: true,
      per_texture_uv_size: true,
      texture_wrap_default: "clamp",
      stretch_cubes: true,
      model_identifier: false,
      animation_loop_wrapping: true,
      quaternion_interpolation: true,
      onActivation() {
        Panels.animations.inside_vue.$data.group_animations_by_file = false;
      }
    };
    let format_page = {
      content: [
        { type: "h3", text: tl("mode.start.format.informations") },
        {
          text: `* One texture can be applied to a model at a time
                    * UV sizes are linked to the size of each cube and cannot be modified, except by stretching the cube
                    * Models can have a maximum of 255 nodes`.replace(/(\t| {4,4})+/g, "")
        },
        { type: "h3", text: tl("mode.start.format.resources") },
        {
          text: [
            "* [Modeling Overview and Style Guide](https://hytale.com/news/2025/12/an-introduction-to-making-models-for-hytale)",
            "* [Modeling Tutorial](https://youtu.be/Q07i3wmGy0Y)"
          ].join("\n")
        }
      ]
    };
    let format_character = new ModelFormat("hytale_character", {
      name: "Hytale Character",
      description: "Create character and attachment models using Hytale's blockymodel format",
      icon: "icon-format_hytale",
      format_page,
      block_size: 64,
      ...common
    });
    let format_prop = new ModelFormat("hytale_prop", {
      name: "Hytale Prop",
      description: "Create prop models using Hytale's blockymodel format",
      icon: "icon-format_hytale",
      format_page,
      block_size: 32,
      ...common
    });
    let hytale_profile = SettingsProfile.all.find((p) => p.name == "Hytale Character");
    if (!hytale_profile) {
      hytale_profile = new SettingsProfile({
        name: "Hytale Character",
        color: 4
      });
      Object.assign(hytale_profile.condition, { type: "format", value: "hytale_character" });
      hytale_profile.settings.shading = false;
      Settings.saveLocalStorages();
    }
    let int_setting = new Setting("hytale_integer_size", {
      name: "Hytale Integer Size",
      category: "edit",
      description: "Restrict cube sizes in hytale formats to full integers. Float values are technically supported but make UV mapping more difficult. Using stretch is recommended instead.",
      type: "toggle",
      value: true
    });
    track(int_setting);
    const integer_size = { get: () => int_setting.value };
    Object.defineProperty(format_character, "integer_size", integer_size);
    Object.defineProperty(format_prop, "integer_size", integer_size);
    const single_texture = { get: () => Collection.all.length == 0 };
    Object.defineProperty(format_character, "single_texture", single_texture);
    Object.defineProperty(format_prop, "single_texture", single_texture);
    codec.format = format_character;
    format_character.codec = codec;
    format_prop.codec = codec;
    track(format_character);
    track(format_prop);
    Language.addTranslations("en", {
      "format_category.hytale": "Hytale"
    });
  }
  function isHytaleFormat() {
    return Format && FORMAT_IDS.includes(Format.id);
  }

  // src/name_overlap.ts
  var Animation = window.Animation;
  function copyAnimationToGroupsWithSameName(animation, source_group) {
    let source_animator = animation.getBoneAnimator(source_group);
    let other_groups = Group.all.filter((g) => g.name == source_group.name && g != source_group);
    for (let group2 of other_groups) {
      let animator2 = animation.getBoneAnimator(group2);
      for (let channel in animator2.channels) {
        if (animator2[channel] instanceof Array) animator2[channel].empty();
      }
      source_animator.keyframes.forEach((kf) => {
        animator2.addKeyframe(kf, guid());
      });
    }
  }
  function setupNameOverlap() {
    Blockbench.on("finish_edit", (arg) => {
      if (isHytaleFormat() && arg.aspects.keyframes && Animation.selected) {
        let changes = false;
        let groups = {};
        if (Timeline.selected_animator) {
          groups[Timeline.selected_animator.name] = [
            Timeline.selected_animator.group
          ];
        }
        for (let group of Group.all) {
          if (!groups[group.name]) groups[group.name] = [];
          groups[group.name].push(group);
        }
        for (let name in groups) {
          if (groups[name].length >= 2) {
            copyAnimationToGroupsWithSameName(Animation.selected, groups[name][0]);
            if (!changes && groups[name].find((g) => g.selected)) changes = true;
          }
        }
        if (changes) {
          Animator.preview();
        }
      }
    });
    let setting3 = new Setting("hytale_duplicate_bone_names", {
      name: "Duplicate Bone Names",
      category: "edit",
      description: "Allow creating duplicate groups names in Hytale formats. Multiple groups with the same name can be used to apply animations to multiple nodes at once.",
      type: "toggle",
      value: false
    });
    let override = Group.addBehaviorOverride({
      condition: () => isHytaleFormat() && setting3.value == true,
      priority: 2,
      behavior: {
        unique_name: false
      }
    });
    track(override, setting3);
  }

  // src/blockyanim.ts
  var FPS = 60;
  var Animation2 = window.Animation;
  function parseAnimationFile(file, content) {
    let animation = new Animation2({
      name: pathToName(file.name, false),
      length: content.duration / FPS,
      loop: content.holdLastKeyframe ? "hold" : "loop",
      path: file.path,
      snapping: FPS
    });
    let quaternion = new THREE.Quaternion();
    let euler = new THREE.Euler(0, 0, 0, "ZYX");
    for (let name in content.nodeAnimations) {
      let anim_data = content.nodeAnimations[name];
      let group_name = name;
      let group = Group.all.find((g) => g.name == group_name);
      let uuid = group ? group.uuid : guid();
      let ba = new BoneAnimator(uuid, animation, group_name);
      animation.animators[uuid] = ba;
      ba.group = group;
      const anim_channels = [
        { channel: "rotation", keyframes: anim_data.orientation },
        { channel: "position", keyframes: anim_data.position },
        { channel: "scale", keyframes: anim_data.shapeStretch },
        { channel: "visibility", keyframes: anim_data.shapeVisible },
        { channel: "uv_offset", keyframes: anim_data.shapeUvOffset }
      ];
      for (let { channel, keyframes } of anim_channels) {
        if (!keyframes || keyframes.length == 0) continue;
        for (let kf_data of keyframes) {
          let data_point;
          if (channel == "visibility") {
            data_point = {
              visibility: kf_data.delta
            };
          } else if (channel == "uv_offset") {
            let delta = kf_data.delta;
            data_point = {
              x: delta.x,
              y: -delta.y
            };
          } else {
            let delta = kf_data.delta;
            if (channel == "rotation") {
              quaternion.set(delta.x, delta.y, delta.z, delta.w);
              euler.setFromQuaternion(quaternion.normalize(), "ZYX");
              data_point = {
                x: Math.radToDeg(euler.x),
                y: Math.radToDeg(euler.y),
                z: Math.radToDeg(euler.z)
              };
            } else {
              data_point = {
                x: delta.x,
                y: delta.y,
                z: delta.z
              };
            }
          }
          let kf = ba.addKeyframe({
            time: kf_data.time / FPS,
            channel,
            interpolation: kf_data.interpolationType == "smooth" ? "catmullrom" : "linear",
            data_points: [data_point]
          });
          if (channel == "scale") {
            kf.uniform = data_point.x == data_point.y && data_point.x == data_point.z;
          }
        }
      }
      if (group) copyAnimationToGroupsWithSameName(animation, group);
    }
    animation.add(false);
    if (!Animation2.selected && Animator.open) {
      animation.select();
    }
  }
  function compileAnimationFile(animation) {
    const nodeAnimations = {};
    const file = {
      formatVersion: 1,
      duration: Math.round(animation.length * FPS) || FPS * 2,
      holdLastKeyframe: animation.loop == "hold",
      nodeAnimations
    };
    const channels = {
      position: "position",
      rotation: "orientation",
      scale: "shapeStretch",
      visibility: "shapeVisible",
      uv_offset: "shapeUvOffset"
    };
    for (let uuid in animation.animators) {
      let animator = animation.animators[uuid];
      let name = animator.name;
      let node_data = {};
      let has_data = false;
      for (let channel in channels) {
        let timeline;
        let hytale_channel_key = channels[channel];
        timeline = timeline = node_data[hytale_channel_key] = [];
        let keyframe_list = animator[channel] && Array.isArray(animator[channel]) ? animator[channel].slice() : [];
        keyframe_list.sort((a, b) => a.time - b.time);
        for (let kf of keyframe_list) {
          let data_point = kf.data_points[0];
          let delta;
          if (channel == "visibility") {
            delta = data_point.visibility;
          } else if (channel == "uv_offset") {
            delta = {
              x: Math.round(parseFloat(data_point.x)),
              y: -Math.round(parseFloat(data_point.y))
            };
            delta = new oneLiner(delta);
          } else {
            if (channel == "rotation") {
              let euler = new THREE.Euler(
                Math.degToRad(kf.calc("x")),
                Math.degToRad(kf.calc("y")),
                Math.degToRad(kf.calc("z")),
                Format.euler_order
              );
              let quaternion = new THREE.Quaternion().setFromEuler(euler);
              delta = {
                x: quaternion.x,
                y: quaternion.y,
                z: quaternion.z,
                w: quaternion.w
              };
            } else {
              delta = {
                x: kf.calc("x"),
                y: kf.calc("y"),
                z: kf.calc("z")
              };
            }
            delta = new oneLiner(delta);
          }
          let kf_output = {
            time: Math.round(kf.time * FPS),
            delta,
            interpolationType: kf.interpolation == "catmullrom" ? "smooth" : "linear"
          };
          if (channel == "uv_offset") console.log(kf_output);
          timeline.push(kf_output);
          has_data = true;
        }
      }
      if (has_data) {
        if (!node_data.shapeUvOffset) {
          node_data.shapeUvOffset = [];
        }
        nodeAnimations[name] = node_data;
      }
    }
    return file;
  }
  function setupAnimationCodec() {
    BarItems.load_animation_file.click = function(...args) {
      if (FORMAT_IDS.includes(Format.id)) {
        Filesystem.importFile({
          resource_id: "blockyanim",
          extensions: ["blockyanim"],
          type: "Blockyanim",
          multiple: true
        }, async function(files) {
          for (let file of files) {
            let content = autoParseJSON(file.content);
            parseAnimationFile(file, content);
          }
        });
        return;
      } else {
        this.dispatchEvent("use");
        this.onClick(...args);
        this.dispatchEvent("used");
      }
    };
    let export_anim = new Action("export_blockyanim", {
      name: "Export Blockyanim",
      icon: "cinematic_blur",
      condition: { formats: FORMAT_IDS, selected: { animation: true } },
      click() {
        let animation;
        animation = Animation2.selected;
        let content = compileJSON(compileAnimationFile(animation), Config.json_compile_options);
        Filesystem.exportFile({
          resource_id: "blockyanim",
          type: "Blockyanim",
          extensions: ["blockyanim"],
          name: animation.name,
          content
        });
      }
    });
    track(export_anim);
    MenuBar.menus.animation.addAction(export_anim);
    Panels.animations.toolbars[0].add(export_anim, 4);
    let handler = Filesystem.addDragHandler("blockyanim", {
      extensions: ["blockyanim"],
      readtype: "text",
      condition: { modes: ["animate"] }
    }, async function(files) {
      for (let file of files) {
        let content = autoParseJSON(file.content);
        parseAnimationFile(file, content);
      }
    });
    track(handler);
    let original_save = Animation2.prototype.save;
    Animation2.prototype.save = function(...args) {
      if (!FORMAT_IDS.includes(Format.id)) {
        return original_save.call(this, ...args);
      }
      let animation;
      animation = this;
      let content = compileJSON(compileAnimationFile(animation), Config.json_compile_options);
      if (isApp && this.path) {
        Blockbench.writeFile(this.path, { content }, (real_path) => {
          this.saved = true;
          this.saved_name = this.name;
          this.path = real_path;
        });
      } else {
        Blockbench.export({
          resource_id: "blockyanim",
          type: "Blockyanim",
          extensions: ["blockyanim"],
          name: animation.name,
          startpath: this.path,
          content
        }, (real_path) => {
          if (isApp) this.path == real_path;
          this.saved = true;
        });
      }
      return this;
    };
    track({
      delete() {
        Animation2.prototype.save = original_save;
      }
    });
    let save_all_listener = BarItems.save_all_animations.on("use", () => {
      if (!isHytaleFormat()) return;
      Animation2.all.forEach((animation) => {
        if (!animation.saved) animation.save();
      });
      return false;
    });
    track(save_all_listener);
    let original_condition = BarItems.export_animation_file.condition;
    BarItems.export_animation_file.condition = () => {
      return Condition(original_condition) && !FORMAT_IDS.includes(Format.id);
    };
    track({
      delete() {
        BarItems.export_animation_file.condition = original_condition;
      }
    });
    let setting3 = new Setting("auto_load_hytale_animations", {
      name: "Auto-load Hytale Animations",
      description: "Automatically load blockyanim files when opening a Hytale model",
      category: "edit",
      type: "toggle",
      value: true
    });
    track(setting3);
  }

  // src/attachments/create.ts
  function getSelectedRootGroups() {
    let groups = Group.all.filter((g) => g.selected && !getOwningAttachment(g));
    return groups.filter((group) => {
      let parent = group.parent;
      while (parent instanceof Group) {
        if (groups.includes(parent)) return false;
        parent = parent.parent;
      }
      return true;
    });
  }
  function createIsPieceWrappers(attachmentName, selectedGroups, collection) {
    let wrappersByParent = /* @__PURE__ */ new Map();
    let collectionRoots = [];
    for (let group of selectedGroups) {
      let parent = group.parent;
      if (parent instanceof Group) {
        let wrapper = wrappersByParent.get(parent) ?? parent.children.find((child) => {
          return child instanceof Group && child.is_piece === true && !!collection?.children.includes(child.uuid);
        });
        if (!wrapper) {
          wrapper = new Group({
            name: attachmentName + ":" + parent.name,
            autouv: 1,
            origin: getBoneAnchor(parent),
            rotation: [0, 0, 0],
            visibility: true
          });
          wrapper.addTo(parent);
          wrapper.init();
          wrapper.extend({
            is_piece: true,
            original_position: [0, 0, 0],
            original_offset: [0, 0, 0]
          });
          wrapper.color = 1;
          wrappersByParent.set(parent, wrapper);
          collectionRoots.push(wrapper);
        }
        group.addTo(wrapper);
      } else {
        group.name = attachmentName + ":" + group.name;
        group.color = 1;
        collectionRoots.push(group);
      }
    }
    return collectionRoots;
  }
  function loadTexturesFromFolder(folderPath) {
    let fs = requireNativeModule("fs");
    let textures = [];
    try {
      let files = fs.readdirSync(folderPath);
      for (let fileName of files) {
        if (fileName.match(/\.png$/i)) {
          let fullPath = PathModule.join(folderPath, fileName);
          let existing = Texture.all.find((t) => t.path === fullPath);
          if (existing) {
            textures.push(existing);
          } else {
            textures.push(new Texture().fromPath(fullPath).add(false, true));
          }
        }
      }
    } catch (err) {
      console.error("Failed to read texture folder:", err);
    }
    return textures;
  }
  function setupCreateAttachment() {
    let create_attachment = new Action("create_hytale_attachment", {
      name: "Create Attachment from Selection",
      icon: "fa-object-group",
      category: "file",
      condition: () => Modes.edit && isHytaleFormat() && getSelectedRootGroups().length > 0,
      click() {
        let selectedGroups = getSelectedRootGroups();
        let defaultName = selectedGroups.length === 1 ? selectedGroups[0].name : "";
        new Dialog({
          id: "create_hytale_attachment",
          title: "Create Attachment",
          width: 540,
          form: {
            name: {
              label: "Attachment Name",
              value: defaultName
            },
            _divider: "_",
            texture_file: {
              label: "Texture File (optional)",
              type: "file",
              extensions: ["png"],
              resource_id: "texture"
            },
            texture_folder: {
              label: "Texture Folder (optional)",
              type: "folder",
              resource_id: "texture"
            }
          },
          onConfirm(result) {
            let name = result.name;
            if (!name) {
              Blockbench.showQuickMessage("Attachment name is required", 2e3);
              return;
            }
            if (Collection.all.some((c) => c.name === name)) {
              Blockbench.showQuickMessage("An attachment with this name already exists", 2e3);
              return;
            }
            selectedGroups = getSelectedRootGroups();
            if (selectedGroups.length === 0) {
              Blockbench.showQuickMessage("No valid groups selected", 2e3);
              return;
            }
            Undo.initEdit({
              collections: [],
              groups: selectedGroups,
              outliner: true,
              textures: [],
              texture_groups: []
            });
            let collectionRoots = createIsPieceWrappers(name, selectedGroups);
            let collection = new Collection({
              name,
              children: collectionRoots.map((g) => g.uuid),
              export_codec: "blockymodel",
              visibility: true
            }).add();
            assignCollectionScope(collection);
            let newTextures = [];
            let textureFile = result.texture_file;
            let textureFolder = result.texture_folder;
            if (textureFile) {
              let existing = Texture.all.find((t) => t.path === textureFile);
              newTextures.push(existing ?? new Texture().fromPath(textureFile).add(false, true));
            } else if (textureFolder) {
              newTextures = loadTexturesFromFolder(textureFolder);
            }
            let textureUuid = processAttachmentTextures(name, newTextures);
            if (textureUuid) {
              collection.texture = textureUuid;
            }
            let textureGroup = TextureGroup.all.find((tg) => tg.name === name);
            let newWrapperGroups = collectionRoots.filter((g) => !selectedGroups.includes(g));
            let entry = Undo.finishEdit("Create attachment", {
              collections: [collection],
              groups: [...selectedGroups, ...newWrapperGroups],
              outliner: true,
              textures: newTextures,
              texture_groups: textureGroup ? [textureGroup] : []
            });
            Canvas.updateAllFaces();
            Codecs.blockymodel.exportCollection(collection).then(() => {
              let saved = entry?.post?.collections?.[collection.uuid];
              if (saved) saved.export_path = collection.export_path;
            });
          }
        }).show();
      }
    });
    track(create_attachment);
    Panels.collections.toolbars[0].add(create_attachment);
  }

  // src/attachments/add_to.ts
  function getSelectedAttachmentCollections() {
    return Collection.selected.filter((c) => c.export_codec === "blockymodel");
  }
  function setupAddToAttachment() {
    let add_to_attachment = new Action("add_to_hytale_attachment", {
      name: "Add Selection to Attachment",
      icon: "box_add",
      category: "file",
      condition: () => Modes.edit && isHytaleFormat() && getSelectedRootGroups().length > 0 && getSelectedAttachmentCollections().length > 0,
      click() {
        let collections = getSelectedAttachmentCollections();
        let selectedGroups = getSelectedRootGroups();
        if (selectedGroups.length === 0) return;
        Undo.initEdit({
          collections,
          groups: selectedGroups,
          outliner: true
        });
        let allNewWrappers = [];
        for (let collection of collections) {
          let newRoots = createIsPieceWrappers(collection.name, selectedGroups, collection);
          collection.children.push(...newRoots.map((root) => root.uuid));
          let newWrapperGroups = newRoots.filter((g) => !selectedGroups.includes(g));
          allNewWrappers.push(...newWrapperGroups);
        }
        Undo.finishEdit("Add to attachment", {
          collections,
          groups: [...selectedGroups, ...allNewWrappers],
          outliner: true
        });
        Canvas.updateAllFaces();
      }
    });
    track(add_to_attachment);
    Panels.collections.toolbars[0].add(add_to_attachment);
  }

  // src/attachments/validation.ts
  function pieceWontAttach(group) {
    if (group.is_piece !== true || !getMainShape(group)) return false;
    let attachment = getOwningAttachment(group);
    return attachment ? !isHeld(attachment) : !detectProjectHeld();
  }
  function getCollectionsWithPieceWarning() {
    let pieces = Group.all.filter(pieceWontAttach);
    let result = /* @__PURE__ */ new Set();
    for (let collection of Collection.all) {
      if (pieces.some((group) => collection.contains(group))) result.add(collection);
    }
    return result;
  }
  function piecePrefix(group) {
    let c = getOwningAttachment(group);
    return c ? `[${c.name}] ` : "";
  }
  function nodeHasPieceWarning(node) {
    if (node instanceof Group) return pieceWontAttach(node);
    return node instanceof Cube && node.parent instanceof Group && pieceWontAttach(node.parent) && getMainShape(node.parent) === node;
  }
  function allValidatorProblems() {
    let errors = [];
    let warnings = [];
    Validator.checks.forEach((check) => {
      errors.push(...check.errors);
      warnings.push(...check.warnings);
    });
    return { errors, warnings };
  }
  function openValidatorForCollection(collection) {
    let prefix = `[${collection.name}] `;
    let ofCollection = (problems) => problems.filter((p) => typeof p.message === "string" && p.message.startsWith(prefix));
    let all = allValidatorProblems();
    Validator.errors.replace(ofCollection(all.errors));
    Validator.warnings.replace(ofCollection(all.warnings));
    Validator.openDialog();
    let dialog = Validator.dialog;
    let originalHide = dialog.hide;
    dialog.hide = function(...args) {
      dialog.hide = originalHide;
      let full = allValidatorProblems();
      Validator.errors.replace(full.errors);
      Validator.warnings.replace(full.warnings);
      return originalHide.apply(this, args);
    };
  }
  var WARNING_ICON_CLASS = "hytale_piece_warning_icon";
  function updateCollectionWarningIcons() {
    if (!isHytaleFormat()) return;
    let warned = getCollectionsWithPieceWarning();
    for (let collection of Collection.all) {
      let li = document.querySelector(`#collections_list li.collection[uuid="${collection.uuid}"]`);
      if (!li) continue;
      let icon = li.querySelector(":scope > ." + WARNING_ICON_CLASS);
      if (!warned.has(collection)) {
        icon?.remove();
        continue;
      }
      if (icon) continue;
      let warningBtn = document.createElement("div");
      warningBtn.className = `in_list_button ${WARNING_ICON_CLASS}`;
      warningBtn.title = "Some attachment pieces in this attachment won't attach in-game";
      warningBtn.innerHTML = '<i class="material-icons icon" style="color: var(--color-warning)">warning</i>';
      warningBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        openValidatorForCollection(collection);
      });
      let firstButton = li.querySelector(".in_list_button:not(." + WARNING_ICON_CLASS + ")");
      if (firstButton) {
        li.insertBefore(warningBtn, firstButton);
      } else {
        li.appendChild(warningBtn);
      }
    }
    document.querySelectorAll("#collections_list li.collection > ." + WARNING_ICON_CLASS).forEach((icon) => {
      let uuid = icon.parentElement?.getAttribute("uuid");
      if (!Collection.all.some((c) => c.uuid === uuid)) icon.remove();
    });
  }
  function setupAttachmentValidation() {
    let piece_check = new ValidatorCheck("hytale_attachment_piece_structure", {
      update_triggers: ["update_selection"],
      condition: { formats: FORMAT_IDS },
      run() {
        for (let group of Group.all) {
          if (!pieceWontAttach(group)) continue;
          this.warn({
            message: `${piecePrefix(group)}"${group.name}" is marked as "Attachment Piece" but has a shape (cube "${getMainShape(group)?.name}"), so it won't attach to a bone in-game. Move the cube into a sub-group to make it attach.`,
            buttons: [{
              name: "Select Group",
              icon: "fa-folder",
              click() {
                Validator.dialog.hide();
                group.select();
              }
            }]
          });
        }
        Vue.nextTick(updateCollectionWarningIcons);
      }
    });
    piece_check.name = "Hytale Attachment Piece Structure";
    track(piece_check);
    track({
      delete() {
        document.querySelectorAll("." + WARNING_ICON_CLASS).forEach((el) => el.remove());
      }
    });
    let outlinerHook = Blockbench.on("get_outliner_node_classes", ({ node, classes }) => {
      if (isHytaleFormat() && nodeHasPieceWarning(node)) classes.push("hytale_outliner_warning");
    });
    let outlinerStyle = Blockbench.addCSS(`
		.outliner_object.hytale_outliner_warning .cube_name { color: var(--color-warning); }
		.outliner_object.hytale_outliner_warning .outliner_toggle { order: 1; }
		.outliner_object.hytale_outliner_warning::after {
			content: 'warning';
			font-family: 'Material Icons';
			color: var(--color-warning);
			font-size: 15px;
			order: 0;
			margin: 0 4px;
		}
	`);
    track(outlinerHook, { delete() {
      outlinerStyle.delete();
    } });
  }

  // src/attachments/detach.ts
  function findPieceWrapper(group, collection) {
    let current = group;
    while (current instanceof Group) {
      if (current.is_piece && collection.children.includes(current.uuid)) {
        return current;
      }
      current = current.parent;
    }
    return void 0;
  }
  function setupDetachFromAttachment() {
    let detach_action = new Action("detach_from_hytale_attachment", {
      name: "Detach from Attachment",
      icon: "move_up",
      category: "edit",
      condition: () => {
        if (!Modes.edit || !isHytaleFormat()) return false;
        let group = Group.first_selected;
        if (!group) return false;
        return !!getOwningAttachment(group);
      },
      click() {
        let selectedGroups = Group.all.filter((g) => g.selected);
        selectedGroups = selectedGroups.filter((g) => getOwningAttachment(g));
        if (selectedGroups.length === 0) return;
        selectedGroups = selectedGroups.filter((group) => {
          let parent = group.parent;
          while (parent instanceof Group) {
            if (selectedGroups.includes(parent)) return false;
            parent = parent.parent;
          }
          return true;
        });
        let allElements = [];
        let allGroups = [];
        let affectedCollections = [];
        for (let group of selectedGroups) {
          let collection = getOwningAttachment(group);
          affectedCollections.safePush(collection);
          allGroups.safePush(group);
          group.forEachChild((obj) => {
            if (obj instanceof Group) allGroups.safePush(obj);
            else allElements.safePush(obj);
          }, Group, true);
          let wrapper = findPieceWrapper(group, collection);
          if (wrapper) allGroups.safePush(wrapper);
        }
        Undo.initEdit({
          collections: affectedCollections,
          groups: allGroups,
          elements: allElements,
          outliner: true
        });
        for (let group of selectedGroups) {
          let collection = getOwningAttachment(group);
          let wrapper = findPieceWrapper(group, collection);
          if (wrapper && wrapper !== group) {
            let wrapperParent = wrapper.parent;
            let insertIndex = wrapper.getParentArray().indexOf(wrapper);
            group.addTo(wrapperParent, insertIndex);
            if (wrapper.children.length === 0) {
              collection.children.remove(wrapper.uuid);
              wrapper.remove(false);
              allGroups.remove(wrapper);
            }
          } else if (wrapper === group) {
            collection.children.remove(group.uuid);
            let children = group.children.slice();
            let parent = group.parent;
            let insertIndex = group.getParentArray().indexOf(group);
            for (let child of children) {
              child.addTo(parent, insertIndex);
            }
            group.remove(false);
            allGroups.remove(group);
          } else {
            collection.children.remove(group.uuid);
            let prefix = collection.name + ":";
            if (group.name.startsWith(prefix)) {
              group.name = group.name.substring(prefix.length);
            }
            group.color = 0;
          }
          group.scope = 0;
          group.forEachChild((node) => {
            node.scope = 0;
          });
          if (collection.children.length === 0) {
            Collection.all.remove(collection);
            affectedCollections.remove(collection);
          }
        }
        Canvas.updateAllPositions();
        Undo.finishEdit("Detach from attachment");
        updateSelection();
      }
    });
    track(detach_action);
    Group.prototype.menu.addAction(detach_action, "#manage");
    track({
      delete() {
        Group.prototype.menu.removeAction(detach_action);
      }
    });
  }

  // src/attachments/index.ts
  function setupCollectionDoubleClick() {
    let collectionsNode = Panels.collections?.node;
    if (!collectionsNode) return;
    function onDblClick(e) {
      if (!isHytaleFormat()) return;
      if (e.target.closest(".in_list_button")) return;
      let target = e.target;
      while (target && !target.classList?.contains("collection")) {
        target = target.parentElement;
      }
      if (!target) return;
      let uuid = target.getAttribute("uuid");
      let collection = Collection.all.find((c) => c.uuid === uuid);
      if (!collection?.export_path) return;
      let structure = Collection.menu.structure;
      if (!Array.isArray(structure)) return;
      let openEntry = structure.find((entry) => typeof entry == "object" && "id" in entry && entry.id === "open");
      if (openEntry && Condition(openEntry.condition, collection)) {
        e.stopPropagation();
        openEntry.click(collection);
      }
    }
    collectionsNode.addEventListener("dblclick", onDblClick, true);
    track({
      delete() {
        collectionsNode.removeEventListener("dblclick", onDblClick, true);
      }
    });
  }
  function setupOutlinerStyles() {
    let style = Blockbench.addCSS(`
		.outliner_object.hytale_attachment_piece > .icon.material-icons:not(.outliner_toggle)::before {
			content: "attachment";
			display: block;
			margin-bottom: 10px;
			margin-right: 10px;
		}
		.outliner_object.hytale_quad > .icon.fa_big.fa-cube::before {
			content: "\\f0c8";
			font-weight: 400;
			font-style: italic;
		}
		.outliner_object.hytale_attachment_piece > input[type=text] {
			text-decoration: underline;
		}
	`);
    let outlinerHook = Blockbench.on("get_outliner_node_classes", ({ node, classes }) => {
      if (isHytaleFormat()) {
        if (node.is_piece) classes.push("hytale_attachment_piece");
        if (node instanceof Cube && node.size().some((v) => Math.epsilon(v, 0))) {
          classes.push("hytale_quad");
        }
      }
    });
    function refreshCubeRows() {
      if (!isHytaleFormat()) return;
      function visit(component) {
        if (component.$props?.node instanceof Cube) component.$forceUpdate();
        component.$children.forEach(visit);
      }
      visit(Panels.outliner.inside_vue);
    }
    let refresh_listeners = ["finished_edit", "undo", "redo"].map((event) => Blockbench.on(event, refreshCubeRows));
    track(outlinerHook, style, ...refresh_listeners);
  }
  function setupAttachments() {
    setupAttachmentTextures();
    setupDelete();
    setupImport();
    setupCreateAttachment();
    setupAddToAttachment();
    setupDetachFromAttachment();
    setupAttachmentValidation();
    setupAttachmentWatcher();
    setupCollectionDoubleClick();
    setupUnload();
    setupCollectionFolders();
    setupCollectionColor();
    setupAttachTo();
    setupAttachmentRename();
    setupHeld();
    setupOutlinerStyles();
  }

  // src/animations.ts
  function setupAnimation() {
    function displayVisibility(animator) {
      let group = animator.getGroup();
      let main_shape = getMainShape(group);
      if (!main_shape) return;
      let scene_object = main_shape.scene_object;
      if (animator.muted.visibility) {
        scene_object.visible = group.visibility;
        return;
      }
      let previous_keyframe;
      let previous_time = -Infinity;
      for (let keyframe of animator.visibility) {
        if (keyframe.time <= Timeline.time && keyframe.time > previous_time) {
          previous_keyframe = keyframe;
          previous_time = keyframe.time;
        }
      }
      if (previous_keyframe && scene_object) {
        scene_object.visible = previous_keyframe.data_points[0]?.visibility != false;
      } else if (scene_object) {
        scene_object.visible = group.visibility;
      }
    }
    BoneAnimator.addChannel("visibility", {
      name: "Visibility",
      mutable: true,
      transform: false,
      max_data_points: 1,
      condition: { formats: FORMAT_IDS },
      displayFrame(animator, multiplier) {
        displayVisibility(animator);
      }
    });
    let vis_property = new Property(KeyframeDataPoint, "boolean", "visibility", {
      label: "Visibility",
      condition: (point) => point.keyframe.channel == "visibility",
      default: true
    });
    track(vis_property);
    let on_exit_anim_mode = Blockbench.on("unselect_mode", (arg) => {
      if (isHytaleFormat() && arg.mode?.id == "animate") {
        Canvas.updateVisibility();
      }
    });
    track(vis_property, on_exit_anim_mode);
    function displayUVOffset(animator) {
      let group = animator.getGroup();
      let cube = getMainShape(group);
      if (!cube) return;
      let updateUV = (offset) => {
        if (offset) {
          offset = offset.map((v) => Math.round(v));
        }
        if (!offset || !offset[0] && !offset[1]) {
          if (!cube.mesh.userData.uv_anim_offset) {
            return;
          } else {
            cube.mesh.userData.uv_anim_offset = false;
          }
        } else {
          cube.mesh.userData.uv_anim_offset = true;
        }
        offset = offset ?? [0, 0];
        let fix_uvs = {};
        for (let fkey in cube.faces) {
          fix_uvs[fkey] = cube.faces[fkey].uv.slice();
          cube.faces[fkey].uv[0] += offset[0];
          cube.faces[fkey].uv[1] += offset[1];
          cube.faces[fkey].uv[2] += offset[0];
          cube.faces[fkey].uv[3] += offset[1];
        }
        Cube.preview_controller.updateUV(cube);
        for (let fkey in cube.faces) {
          cube.faces[fkey].uv.replace(fix_uvs[fkey]);
        }
      };
      if (animator.muted.uv_offset) {
        updateUV();
        return;
      }
      let previous_keyframe;
      let previous_time = -Infinity;
      for (let keyframe of animator.uv_offset) {
        if (keyframe.time <= Timeline.time && keyframe.time > previous_time) {
          previous_keyframe = keyframe;
          previous_time = keyframe.time;
        }
      }
      if (previous_keyframe) {
        updateUV(previous_keyframe.getArray());
      } else if (true) {
        updateUV();
      }
    }
    BoneAnimator.addChannel("uv_offset", {
      name: "UV Offset",
      mutable: true,
      transform: true,
      max_data_points: 1,
      condition: { formats: FORMAT_IDS },
      displayFrame(animator, multiplier) {
        displayUVOffset(animator);
      }
    });
    let original_condition = KeyframeDataPoint.properties.z.condition;
    KeyframeDataPoint.properties.z.condition = (point) => {
      if (point.keyframe.channel == "uv_offset") return false;
      return Condition(original_condition, point);
    };
    function weightedCubicBezier(t) {
      let P0 = 0, P1 = 0.05, P2 = 0.95, P3 = 1;
      let W0 = 2, W1 = 1, W2 = 2, W3 = 1;
      let b0 = (1 - t) ** 3;
      let b1 = 3 * (1 - t) ** 2 * t;
      let b2 = 3 * (1 - t) * t ** 2;
      let b3 = t ** 3;
      let w0 = b0 * W0;
      let w1 = b1 * W1;
      let w2 = b2 * W2;
      let w3 = b3 * W3;
      let numerator = w0 * P0 + w1 * P1 + w2 * P2 + w3 * P3;
      let denominator = w0 + w1 + w2 + w3;
      return numerator / denominator;
    }
    let on_interpolate = Blockbench.on("interpolate_keyframes", (arg) => {
      if (!isHytaleFormat()) return;
      if (!arg.use_quaternions || !arg.t || arg.t == 1) return;
      if (arg.keyframe_before.interpolation != "catmullrom" || arg.keyframe_after.interpolation != "catmullrom") return;
      return {
        t: weightedCubicBezier(arg.t)
      };
    });
    track(on_interpolate);
    let original_display_scale = BoneAnimator.prototype.displayScale;
    let original_display_rotation = BoneAnimator.prototype.displayRotation;
    let original_show_default_pose = Animator.showDefaultPose;
    BoneAnimator.prototype.displayScale = function displayScale(array, multiplier = 1) {
      if (!array) return this;
      if (isHytaleFormat()) {
        let target_shape = getMainShape(this.group);
        if (target_shape) {
          let initial_stretch = target_shape.stretch.slice();
          target_shape.stretch.V3_set([
            initial_stretch[0] * (1 + (array[0] - 1) * multiplier),
            initial_stretch[1] * (1 + (array[1] - 1) * multiplier),
            initial_stretch[2] * (1 + (array[2] - 1) * multiplier)
          ]);
          Cube.preview_controller.updateGeometry(target_shape);
          target_shape.stretch.V3_set(initial_stretch);
        }
        return this;
      }
      return original_display_scale.call(this, array, multiplier);
    };
    if (Blockbench.isOlderThan("5.1.0")) {
      BoneAnimator.prototype.displayRotation = function displayRotation(array, multiplier = 1) {
        if (isHytaleFormat() && array) {
          let bone = this.group.scene_object;
          let euler = Reusable.euler1.set(
            Math.degToRad(array[0]) * multiplier,
            Math.degToRad(array[1]) * multiplier,
            Math.degToRad(array[2]) * multiplier,
            bone.rotation.order
          );
          let q2 = Reusable.quat2.setFromEuler(euler);
          bone.quaternion.multiply(q2);
          return this;
        }
        return original_display_rotation.call(this, array, multiplier);
      };
    }
    Animator.showDefaultPose = function(reduced_updates, ...args) {
      original_show_default_pose(reduced_updates, ...args);
      if (isHytaleFormat()) {
        for (let cube of Cube.all) {
          Cube.preview_controller.updateGeometry(cube);
        }
      }
    };
    track({
      delete() {
        BoneAnimator.prototype.displayScale = original_display_scale;
        if (Blockbench.isOlderThan("5.1.0-beta.4")) {
          BoneAnimator.prototype.displayRotation = original_display_rotation;
        }
        Animator.showDefaultPose = original_show_default_pose;
      }
    });
    const per_shape_channels = /* @__PURE__ */ new Set(["scale", "visibility", "uv_offset"]);
    const on_init_edit = Blockbench.on("init_edit", (arg) => {
      if (!isHytaleFormat()) return;
      if (arg.aspects.keyframes?.length == 1 && per_shape_channels.has(arg.aspects.keyframes[0].channel)) {
        let kf = arg.aspects.keyframes[0];
        let group = kf.animator.group;
        if (!group.name) return;
        let shape = getMainShape(group);
        if (shape) return;
        if (document.getElementById("toast_notification_list").children.length) return;
        Blockbench.showToastNotification({
          id: "hytale_no_connected_shape_toast",
          text: `The group "${group.name}" has no connected shape, so the ${kf.channel} animation will not apply. Click to learn more.`,
          icon: "fa-cube",
          expire: 20 * 1e3,
          click: () => {
            Blockbench.showMessageBox({
              title: "No connected shape",
              icon: "info",
              width: 500,
              message: `Scale, visibility, and UV animations only apply to one cube that's directly connected to the group. No shape is directly connected to this group.

For Hytale, the first cube inside a group qualifies as directly connected if it matches the following criteria:
* The cube must be directly parented to the group
* The rotation value of the cube itself must be 0`
            });
            return true;
          }
        });
      }
    });
    track(on_init_edit);
  }

  // src/element.ts
  function setupElements() {
    let property_shading_mode = new Property(Cube, "enum", "shading_mode", {
      default: "flat",
      values: ["flat", "standard", "fullbright", "reflective"],
      condition: { formats: FORMAT_IDS },
      inputs: {
        element_panel: {
          input: { label: "Shading Mode", type: "select", options: {
            flat: "Flat",
            standard: "Standard",
            fullbright: "Always Lit",
            reflective: "Reflective"
          } },
          onChange(value, elements) {
            Canvas.updateView({ elements, element_aspects: { faces: true } });
          }
        }
      }
    });
    track(property_shading_mode);
    let property_double_sided = new Property(Cube, "boolean", "double_sided", {
      condition: { formats: FORMAT_IDS },
      inputs: {
        element_panel: {
          input: { label: "Double Sided", type: "checkbox" },
          onChange() {
            Canvas.updateView({ elements: Cube.all, element_aspects: { transform: true, faces: true } });
          }
        }
      }
    });
    track(property_double_sided);
    let is_piece_property = new Property(Group, "boolean", "is_piece", {
      condition: { formats: FORMAT_IDS },
      inputs: {
        element_panel: {
          input: {
            label: "Attachment Piece",
            type: "checkbox",
            description: "When checked, the node will be attached to a node of the same name when displayed as an attachment in-game."
          }
        }
      }
    });
    track(is_piece_property);
    let original_position_property = new Property(Group, "vector", "original_position", {
      condition: { formats: FORMAT_IDS }
    });
    track(original_position_property);
    let original_offset_property = new Property(Group, "vector", "original_offset", {
      condition: { formats: FORMAT_IDS }
    });
    track(original_offset_property);
    let original_stretch_property = new Property(Group, "vector", "original_stretch", {
      condition: { formats: FORMAT_IDS },
      default: [1, 1, 1]
    });
    track(original_stretch_property);
    let original_rotation_property = new Property(Group, "vector", "original_rotation", {
      condition: { formats: FORMAT_IDS }
    });
    track(original_rotation_property);
    let file_parent_property = new Property(Group, "string", "file_parent", {
      condition: { formats: FORMAT_IDS }
    });
    track(file_parent_property);
    let group_file_hidden_property = new Property(Group, "boolean", "file_hidden", {
      condition: { formats: FORMAT_IDS }
    });
    track(group_file_hidden_property);
    let cube_file_hidden_property = new Property(Cube, "boolean", "file_hidden", {
      condition: { formats: FORMAT_IDS }
    });
    track(cube_file_hidden_property);
    const transparent_property = new Property(CubeFace, "boolean", "transparent", {
      condition: { formats: FORMAT_IDS },
      default: false
    });
    const transparent_toggle = new Toggle("toggle_hytale_transparent", {
      name: "Transparent Face",
      icon: "wine_bar",
      category: "uv",
      condition: { formats: FORMAT_IDS },
      onChange(value) {
        Undo.initEdit({ elements: Cube.selected });
        for (let cube of Cube.selected) {
          for (let fkey of UVEditor.getFaces(cube)) {
            cube.faces[fkey].transparent = value;
          }
        }
        Undo.finishEdit("Toggle Transparent");
      }
    });
    Toolbars.uv_editor.add(transparent_toggle);
    const on_update_transparent = Blockbench.on("update_selection", (arg) => {
      if (!Condition(transparent_toggle.condition)) return;
      let value = false;
      for (let cube of Cube.selected) {
        for (let fkey of UVEditor.getFaces(cube)) {
          if (cube.faces[fkey].transparent) value = true;
        }
      }
      if (value != transparent_toggle.value) {
        transparent_toggle.value = value;
        transparent_toggle.updateEnabledState();
      }
    });
    track(transparent_toggle, transparent_property, on_update_transparent);
    const uv_lock_property = new Property(CubeFace, "boolean", "uv_lock", {
      condition: { formats: FORMAT_IDS },
      default: false
    });
    const uv_lock_toggle = new Toggle("toggle_hytale_uv_lock", {
      name: "Toggle UV Lock",
      icon: "sync_lock",
      category: "uv",
      condition: { formats: FORMAT_IDS },
      onChange(value) {
        Undo.initEdit({ elements: Cube.selected });
        for (let cube of Cube.selected) {
          for (let fkey of UVEditor.getFaces(cube)) {
            cube.faces[fkey].uv_lock = value;
          }
        }
        Undo.finishEdit("Toggle UV Lock");
      }
    });
    Toolbars.uv_editor.add(uv_lock_toggle);
    const on_update = Blockbench.on("update_selection", (arg) => {
      if (!Condition(uv_lock_toggle.condition)) return;
      let value = false;
      for (let cube of Cube.selected) {
        for (let fkey of UVEditor.getFaces(cube)) {
          if (cube.faces[fkey].uv_lock) value = true;
        }
      }
      if (value != uv_lock_toggle.value) {
        uv_lock_toggle.value = value;
        uv_lock_toggle.updateEnabledState();
      }
    });
    track(uv_lock_toggle, uv_lock_property, on_update);
    let add_quad_action = new Action("hytale_add_quad", {
      name: "Add Quad",
      icon: "highlighter_size_5",
      category: "edit",
      condition: { formats: FORMAT_IDS, modes: ["edit"] },
      click() {
        let color = Math.floor(Math.random() * markerColors.length);
        let initial = "pos_z";
        function runEdit(amended, normal) {
          Undo.initEdit({ outliner: true, elements: [], selection: true }, amended);
          let base_quad = new Cube({
            autouv: settings.autouv.value ? 1 : 0,
            // @ts-ignore
            double_sided: true,
            box_uv: false,
            color
          }).init();
          base_quad.mapAutoUV();
          let group = getCurrentGroup();
          if (group) {
            base_quad.addTo(group);
            if (settings.inherit_parent_color.value) base_quad.color = group.color;
          }
          let texture = Texture.all.length && Format.single_texture ? Texture.getDefault().uuid : false;
          for (let face in base_quad.faces) {
            base_quad.faces[face].texture = null;
          }
          let size = [8, 8, 8];
          let positive = normal.startsWith("pos");
          switch (normal[4]) {
            case "x": {
              base_quad.faces.west.texture = positive ? null : texture;
              base_quad.faces.east.texture = positive ? texture : null;
              size[0] = 0;
              break;
            }
            case "y": {
              base_quad.faces.down.texture = positive ? null : texture;
              base_quad.faces.up.texture = positive ? texture : null;
              size[1] = 0;
              break;
            }
            case "z": {
              base_quad.faces.north.texture = positive ? null : texture;
              base_quad.faces.south.texture = positive ? texture : null;
              size[2] = 0;
              break;
            }
          }
          let pos1 = group ? group.origin.slice() : [0, 0, 0];
          base_quad.extend({
            from: [pos1[0] - size[0] / 2, pos1[1], pos1[2] - size[2] / 2],
            to: [pos1[0] + size[0] / 2, pos1[1] + size[1], pos1[2] + size[2] / 2],
            origin: pos1.slice()
          });
          let fkey = Object.keys(base_quad.faces).find((fkey2) => base_quad.faces[fkey2].texture != null);
          UVEditor.getSelectedFaces(base_quad, true).replace([fkey]);
          base_quad.select();
          Canvas.updateView({ elements: [base_quad], element_aspects: { transform: true, geometry: true, faces: true } });
          Undo.finishEdit("Add quad", { outliner: true, elements: selected, selection: true });
          Vue.nextTick(function() {
            if (settings.create_rename.value) {
              base_quad.rename();
            }
          });
        }
        runEdit(false, initial);
        Undo.amendEdit({
          normal: {
            type: "inline_select",
            value: initial,
            label: "Normal",
            options: {
              "pos_x": "+X",
              "neg_x": "-X",
              "pos_y": "+Y",
              "neg_y": "-Y",
              "pos_z": "+Z",
              "neg_z": "-Z"
            }
          }
        }, (form) => {
          runEdit(true, form.normal);
        });
      }
    });
    track(add_quad_action);
    let add_element_menu = BarItems.add_element.side_menu;
    add_element_menu.addAction(add_quad_action);
    let set_uv_mode_original = Cube.prototype.setUVMode;
    Cube.prototype.setUVMode = function(box_uv, ...args) {
      if (isHytaleFormat()) {
        if (cubeIsQuad(this) && box_uv) return;
      }
      return set_uv_mode_original.call(this, box_uv, ...args);
    };
    track({
      delete() {
        Cube.prototype.setUVMode = set_uv_mode_original;
      }
    });
    let original_add_group_click = BarItems.group_elements.click;
    BarItems.group_elements.click = function(...args) {
      if (!isHytaleFormat() || Outliner.selected.length !== 1 || Group.multi_selected.length > 0) {
        return original_add_group_click.apply(this, args);
      }
      let element = Outliner.selected[0];
      if (!(element instanceof Cube)) {
        return original_add_group_click.apply(this, args);
      }
      let has_rotation = element.rotation.some((v) => v !== 0);
      Undo.initEdit({
        outliner: true,
        elements: has_rotation ? [element] : [],
        groups: []
      });
      let base_group = new Group({
        origin: element.origin,
        rotation: has_rotation ? [...element.rotation] : void 0,
        name: element.name === "cube" ? void 0 : element.name
      });
      base_group.sortInBefore(element);
      base_group.isOpen = true;
      base_group.init();
      if (base_group.getTypeBehavior("unique_name")) {
        base_group.createUniqueName();
      }
      element.addTo(base_group);
      if (has_rotation) {
        element.rotation = [0, 0, 0];
      }
      element.preview_controller.updateTransform(element);
      base_group.select();
      Undo.finishEdit("Add group", {
        outliner: true,
        elements: has_rotation ? [element] : [],
        groups: [base_group]
      });
      Vue.nextTick(function() {
        updateSelection();
        if (settings.create_rename.value) {
          base_group.rename();
        }
        base_group.showInOutliner();
        Blockbench.dispatchEvent("add_group", { object: base_group });
      });
    };
    track({
      delete() {
        BarItems.group_elements.click = original_add_group_click;
      }
    });
    let inflate_condition_original = BarItems.slider_inflate.condition;
    BarItems.slider_inflate.condition = () => {
      if (isHytaleFormat()) return false;
      return Condition(inflate_condition_original);
    };
    track({
      delete() {
        BarItems.slider_inflate.condition = inflate_condition_original;
      }
    });
    Blockbench.on("finish_edit", (arg) => {
      if (!FORMAT_IDS.includes(Format.id)) return;
      if (arg.aspects?.elements) {
        let uv_changes = false;
        for (let element of arg.aspects.elements) {
          if (element instanceof Cube == false) continue;
          if (!element.autouv) {
            element.autouv = 1;
            element.mapAutoUV();
            element.preview_controller.updateUV(element);
            uv_changes = true;
          }
          if (element.inflate) {
            element.inflate = 0;
            element.preview_controller.updateGeometry(element);
            TickUpdates.selection = true;
          }
        }
        if (uv_changes) {
          UVEditor.vue.$forceUpdate();
        }
      }
    });
  }

  // src/quad_conversion.ts
  var FACE_AXIS = {
    east: 0,
    west: 0,
    up: 1,
    down: 1,
    south: 2,
    north: 2
  };
  var AXIS_FACES = [["east", "west"], ["up", "down"], ["south", "north"]];
  var FACE_UV_AXES = {
    north: { u: 0, v: 1 },
    south: { u: 0, v: 1 },
    west: { u: 2, v: 1 },
    east: { u: 2, v: 1 },
    up: { u: 0, v: 2 },
    down: { u: 0, v: 2 }
  };
  var DEFAULT_DEPTH = 1;
  function isFaceEnabled(cube, fkey) {
    return cube.faces[fkey].texture !== null;
  }
  function pickQuadFace(cube) {
    let size = cube.size().map(Math.abs);
    let axis = 2;
    for (let a of [1, 0]) {
      if (size[a] < size[axis]) axis = a;
    }
    let [pos, neg] = AXIS_FACES[axis];
    if (!isFaceEnabled(cube, pos) && isFaceEnabled(cube, neg)) return neg;
    return pos;
  }
  function layoutFacesAroundFront(cube, front_key, new_faces) {
    let front = cube.faces[front_key];
    let u = Math.min(front.uv[0], front.uv[2]);
    let v = Math.min(front.uv[1], front.uv[3]);
    let width = Math.abs(front.uv[2] - front.uv[0]);
    let height = Math.abs(front.uv[3] - front.uv[1]);
    let front_axes = FACE_UV_AXES[front_key];
    let front_u = front.rotation == 90 || front.rotation == 270 ? front_axes.v : front_axes.u;
    let normal_axis = FACE_AXIS[front_key];
    for (let fkey of new_faces) {
      let axis = FACE_AXIS[fkey];
      let start;
      let depth_uv_axis = null;
      if (axis == normal_axis) {
        start = [u, v];
      } else if (axis == front_u) {
        start = [u + width, v];
        depth_uv_axis = "u";
      } else {
        start = [u, v + height];
        depth_uv_axis = "v";
      }
      let rotation = !depth_uv_axis || FACE_UV_AXES[fkey][depth_uv_axis] == normal_axis ? 0 : 90;
      cube.faces[fkey].extend({ uv: [...start, ...start], rotation });
    }
  }
  function convertCubeToQuad(cube, fkey) {
    let axis = FACE_AXIS[fkey];
    let plane = (cube.from[axis] + cube.to[axis]) / 2;
    cube.from[axis] = plane;
    cube.to[axis] = plane;
    let kept = cube.faces[fkey];
    if (kept.texture === null) {
      let source = Object.values(cube.faces).find((face) => face.texture !== null);
      kept.texture = source ? source.texture : false;
    }
    for (let key in cube.faces) {
      if (key != fkey) cube.faces[key].texture = null;
    }
    cube.mapAutoUV();
    UVEditor.getSelectedFaces(cube, true).replace([fkey]);
  }
  function convertQuadToCube(cube, depth) {
    let size = cube.size();
    let axis = [2, 1, 0].find((a) => size[a] == 0);
    let front_key = AXIS_FACES[axis].find((fkey) => isFaceEnabled(cube, fkey)) ?? Object.keys(cube.faces).find((fkey) => isFaceEnabled(cube, fkey));
    let front = front_key ? cube.faces[front_key] : null;
    cube.from[axis] -= depth / 2;
    cube.to[axis] += depth / 2;
    let new_faces = Object.keys(cube.faces).filter((fkey) => !isFaceEnabled(cube, fkey));
    let texture = front ? front.texture : false;
    for (let fkey of new_faces) {
      cube.faces[fkey].extend({ texture, uv: [0, 0, 0, 0], rotation: 0 });
    }
    if (front) layoutFacesAroundFront(cube, front_key, new_faces);
    cube.mapAutoUV();
  }
  function setupQuadConversion() {
    let convert_to_quad = new Action("hytale_convert_to_quad", {
      name: "Convert to Quad",
      description: "Flatten the selected cubes into quads, keeping one face",
      icon: "highlighter_size_5",
      category: "edit",
      condition: { formats: FORMAT_IDS, modes: ["edit"], method: () => Cube.selected.some((cube) => !cubeIsQuad(cube)) },
      click() {
        let targets = Cube.selected.filter((cube) => !cubeIsQuad(cube));
        if (!targets.length) return;
        function runEdit(amended, normal) {
          Undo.initEdit({ elements: targets }, amended);
          for (let cube of targets) {
            convertCubeToQuad(cube, normal == "auto" ? pickQuadFace(cube) : normal);
          }
          Canvas.updateView({ elements: targets, element_aspects: { geometry: true, faces: true, uv: true } });
          updateSelection();
          Undo.finishEdit("Convert to quad");
        }
        runEdit(false, "auto");
        Undo.amendEdit({
          normal: {
            type: "inline_select",
            value: "auto",
            label: "Normal",
            options: {
              auto: "Auto",
              east: "+X",
              west: "-X",
              up: "+Y",
              down: "-Y",
              south: "+Z",
              north: "-Z"
            }
          }
        }, (form) => {
          runEdit(true, form.normal);
        });
      }
    });
    let convert_to_cube = new Action("hytale_convert_to_cube", {
      name: "Convert to Cube",
      description: "Give the selected quads depth and enable all their faces",
      icon: "fa-cube",
      category: "edit",
      condition: { formats: FORMAT_IDS, modes: ["edit"], method: () => Cube.selected.some((cube) => cubeIsQuad(cube)) },
      click() {
        let targets = Cube.selected.filter((cube) => cubeIsQuad(cube));
        if (!targets.length) return;
        function runEdit(amended, depth) {
          Undo.initEdit({ elements: targets }, amended);
          for (let cube of targets) {
            convertQuadToCube(cube, depth > 0 ? depth : DEFAULT_DEPTH);
          }
          Canvas.updateView({ elements: targets, element_aspects: { geometry: true, faces: true, uv: true } });
          updateSelection();
          Undo.finishEdit("Convert to cube");
        }
        runEdit(false, DEFAULT_DEPTH);
        Undo.amendEdit({
          depth: { type: "number", value: DEFAULT_DEPTH, label: "Depth", min: 0.01, step: 1 }
        }, (form) => {
          runEdit(true, form.depth);
        });
      }
    });
    track(convert_to_quad, convert_to_cube);
    let cube_menu = Cube.prototype.menu;
    let structure = Array.isArray(cube_menu.structure) ? cube_menu.structure : [];
    let mesh_index = structure.findIndex((item) => item === "convert_to_mesh" || item instanceof Action && item.id === "convert_to_mesh");
    let position = mesh_index >= 0 ? mesh_index + 1 : "#settings";
    cube_menu.addAction(convert_to_cube, position);
    cube_menu.addAction(convert_to_quad, position);
    MenuBar.menus.transform.addAction(convert_to_quad);
    MenuBar.menus.transform.addAction(convert_to_cube);
  }

  // src/uv_cycling.ts
  var cycleState = null;
  var CLICK_THRESHOLD = 4;
  function screenToUV(event) {
    const frame = document.getElementById("uv_frame").getBoundingClientRect();
    const vue = UVEditor.vue;
    return {
      x: (event.clientX - frame.left) / vue.inner_width * UVEditor.getResolution(0),
      y: (event.clientY - frame.top) / vue.inner_height * UVEditor.getResolution(1)
    };
  }
  function isNear(event, x, y) {
    return Math.abs(event.clientX - x) <= CLICK_THRESHOLD && Math.abs(event.clientY - y) <= CLICK_THRESHOLD;
  }
  function isPointInRect(x, y, rect) {
    const minX = Math.min(rect.ax, rect.bx);
    const maxX = Math.max(rect.ax, rect.bx);
    const minY = Math.min(rect.ay, rect.by);
    const maxY = Math.max(rect.ay, rect.by);
    return x >= minX && x <= maxX && y >= minY && y <= maxY;
  }
  function getFacesAtUVPosition(uvX, uvY) {
    const faces = [];
    for (const cube of Cube.all) {
      if (!cube.visibility || cube.locked) continue;
      for (const faceKey2 in cube.faces) {
        const face = cube.faces[faceKey2];
        if (face.enabled === false) continue;
        if (face.texture === null) continue;
        if (!isPointInRect(uvX, uvY, face.getBoundingRect())) continue;
        if (face.getTexture() != UVEditor.texture && UVEditor.texture != 0) continue;
        faces.push({ cube, faceKey: faceKey2 });
      }
    }
    faces.sort((a, b) => {
      if (a.cube.name !== b.cube.name) {
        return a.cube.name.localeCompare(b.cube.name);
      }
      return a.faceKey.localeCompare(b.faceKey);
    });
    const currentSelectedFaces = UVEditor.selected_faces || [];
    const currentCube = Cube.selected[0];
    if (currentCube && currentSelectedFaces.length > 0) {
      const currentFaceKey = currentSelectedFaces[0];
      const currentIndex = faces.findIndex(
        (f) => f.cube.uuid === currentCube.uuid && f.faceKey === currentFaceKey
      );
      if (currentIndex > 0) {
        return [...faces.slice(currentIndex), ...faces.slice(0, currentIndex)];
      }
    }
    return faces;
  }
  function isFaceSelected(cube, faceKey2) {
    return cube.selected && UVEditor.getSelectedFaces(cube).includes(faceKey2);
  }
  function selectFace(cube, faceKey2) {
    cube.select();
    UVEditor.getSelectedFaces(cube, true).replace([faceKey2]);
    UVEditor.vue.$forceUpdate();
    Canvas.updateView({
      elements: [cube],
      element_aspects: { faces: true }
    });
  }
  function setupUVCycling() {
    const uvPanel = Panels.uv;
    if (!uvPanel) return;
    function initializeClickHandler() {
      const uv_viewport = uvPanel.node?.querySelector("#uv_viewport");
      if (!uv_viewport) return false;
      let pendingClick = null;
      function handleMouseDown(event) {
        if (!FORMAT_IDS.includes(Format.id)) return;
        if (Modes.paint) return;
        if (event.button !== 0) return;
        pendingClick = { x: event.clientX, y: event.clientY };
      }
      function handleMouseUp(event) {
        if (!pendingClick) return;
        if (event.button !== 0) return;
        const { x, y } = pendingClick;
        pendingClick = null;
        if (UVEditor.vue.dragging_uv || !isNear(event, x, y)) {
          cycleState = null;
          return;
        }
        const isSamePosition = cycleState !== null && isNear(event, cycleState.lastClickX, cycleState.lastClickY);
        const uvPos = screenToUV(event);
        const faces = getFacesAtUVPosition(uvPos.x, uvPos.y);
        if (isSamePosition && faces.length > 1) {
          const { cube, faceKey: faceKey2 } = isFaceSelected(faces[0].cube, faces[0].faceKey) ? faces[1] : faces[0];
          setTimeout(() => selectFace(cube, faceKey2), 50);
        }
        cycleState = faces.length > 1 ? { lastClickX: event.clientX, lastClickY: event.clientY } : null;
      }
      uv_viewport.addEventListener("mousedown", handleMouseDown);
      uv_viewport.addEventListener("mouseup", handleMouseUp);
      track({
        delete() {
          uv_viewport.removeEventListener("mousedown", handleMouseDown);
          uv_viewport.removeEventListener("mouseup", handleMouseUp);
        }
      });
      return true;
    }
    if (uvPanel.node && initializeClickHandler()) return;
    let attempts = 0;
    const interval = setInterval(() => {
      attempts++;
      if (uvPanel.node && initializeClickHandler()) {
        clearInterval(interval);
      } else if (attempts >= 50) {
        clearInterval(interval);
      }
    }, 100);
    track({ delete() {
      clearInterval(interval);
    } });
  }

  // src/model_info.ts
  var MAX_NODE_COUNT = 255;
  function getModelNodes() {
    let nodes = [];
    let owners = getAttachmentOwners();
    function visit(element) {
      if (!(element instanceof Group || element instanceof Cube)) return;
      if (!element.export) return;
      if (owners.has(element)) return;
      if (element instanceof Cube) {
        nodes.push({ shape: element });
        return;
      }
      let node = { group: element };
      nodes.push(node);
      for (let child of element.children) {
        if (!child.export) continue;
        if (!node.shape && qualifiesAsMainShape(child)) {
          node.shape = child;
        } else {
          visit(child);
        }
      }
    }
    for (let node of Outliner.root) visit(node);
    return nodes;
  }
  function getShapeTriangles(cube) {
    let face_count = cubeIsQuad(cube) ? 1 : Object.values(cube.faces).filter((face) => face.texture != null).length;
    return face_count * 2 * (cube.double_sided ? 2 : 1);
  }
  function getStats(nodes) {
    let stats = { nodes: nodes.length, bones: 0, triangles: 0 };
    for (let node of nodes) {
      if (node.group) stats.bones++;
      if (node.shape) stats.triangles += getShapeTriangles(node.shape);
    }
    return stats;
  }
  function isInSelection(node) {
    let current = node;
    while (current instanceof OutlinerNode) {
      if (current.selected) return true;
      current = current.parent;
    }
    return false;
  }
  function setupModelInfo() {
    const memory_key = "hytale_model_info";
    StateMemory.init(memory_key, "boolean", false);
    let style = Blockbench.addCSS(`
		.preview > .hytale_model_info {
			position: absolute;
			top: 6px;
			left: 8px;
			display: grid;
			grid-template-columns: auto auto;
			column-gap: 12px;
			pointer-events: none;
			font-size: 0.9em;
			line-height: 1.4;
		}
		.hytale_model_info > .hytale_model_info_heading {
			grid-column: span 2;
			color: var(--color-subtle_text);
			text-transform: uppercase;
		}
		.hytale_model_info > .hytale_model_info_heading:not(:first-child) {
			margin-top: 6px;
		}
		.hytale_model_info > .hytale_model_info_value {
			text-align: right;
		}
		.hytale_model_info > .hytale_model_info_value.over_limit {
			color: var(--color-error);
		}
	`);
    track(style);
    let overlays = /* @__PURE__ */ new Map();
    function getOverlay(preview) {
      let overlay = overlays.get(preview);
      if (!overlay) {
        overlay = Interface.createElement("div", { class: "hytale_model_info" });
        preview.node.append(overlay);
        overlays.set(preview, overlay);
      }
      return overlay;
    }
    function hideOverlays() {
      for (let overlay of overlays.values()) overlay.style.display = "none";
    }
    function updateOverlays() {
      if (!StateMemory.get(memory_key) || !isHytaleFormat() || !Modes.edit) {
        hideOverlays();
        return;
      }
      let nodes = getModelNodes();
      let content = [];
      function addSection(heading, stats, node_limit) {
        content.push(Interface.createElement("div", { class: "hytale_model_info_heading" }, heading));
        let nodes_text = stringifyLargeInt(stats.nodes) + (node_limit ? " / " + node_limit : "");
        let rows = [
          ["Nodes", nodes_text, node_limit != void 0 && stats.nodes > node_limit],
          ["Bones", stringifyLargeInt(stats.bones)],
          ["Triangles", stringifyLargeInt(stats.triangles)]
        ];
        for (let [label, value, over_limit] of rows) {
          content.push(
            Interface.createElement("div", {}, label),
            Interface.createElement("div", { class: "hytale_model_info_value" + (over_limit ? " over_limit" : "") }, value)
          );
        }
      }
      addSection("Total", getStats(nodes), MAX_NODE_COUNT);
      if (Outliner.selected.length || Group.first_selected) {
        addSection("Selected", getStats(nodes.filter((node) => {
          return node.group && isInSelection(node.group) || node.shape && isInSelection(node.shape);
        })));
      }
      for (let preview of Preview.all) {
        if (preview.offscreen) continue;
        let overlay = getOverlay(preview);
        overlay.replaceChildren(...content.map((node) => node.cloneNode(true)));
        overlay.style.display = "";
      }
    }
    const dialog = ViewOptionsDialog;
    dialog.form_config[memory_key] = {
      label: "Model Info",
      description: "Show node, bone and triangle counts of the model and the selection in the viewport",
      type: "checkbox",
      style: "toggle_switch",
      value: StateMemory.get(memory_key),
      condition: () => isHytaleFormat() && Modes.edit
    };
    const original_form_change = dialog.onFormChange;
    dialog.onFormChange = function(result) {
      original_form_change.call(this, result);
      let enabled = result[memory_key];
      if (typeof enabled != "boolean") return;
      if (enabled != StateMemory.get(memory_key)) {
        StateMemory.set(memory_key, enabled);
        updateOverlays();
      }
    };
    if (dialog.object) dialog.build();
    let listeners = ["update_selection", "finished_edit", "select_mode", "select_project"].map((event) => Blockbench.on(event, updateOverlays));
    let unselect_listener = Blockbench.on("unselect_project", hideOverlays);
    track(...listeners, unselect_listener, {
      delete() {
        delete dialog.form_config[memory_key];
        dialog.onFormChange = original_form_change;
        if (dialog.object) dialog.build();
        for (let overlay of overlays.values()) overlay.remove();
        overlays.clear();
      }
    });
    updateOverlays();
  }

  // src/validation.ts
  function setupChecks() {
    let check = new ValidatorCheck("hytale_node_count", {
      update_triggers: ["update_selection"],
      condition: { formats: FORMAT_IDS },
      run() {
        let node_count = getModelNodes().length;
        if (node_count > MAX_NODE_COUNT) {
          this.fail({
            message: `The model contains ${node_count} nodes, which exceeds the maximum of ${MAX_NODE_COUNT} that Hytale will display.`
          });
        }
      }
    });
    check.name = "Hytale Node Count";
    track(check);
    let uv_check = new ValidatorCheck("hytale_uv_size", {
      update_triggers: ["update_selection"],
      condition: { formats: FORMAT_IDS },
      run() {
        for (let texture of Texture.all) {
          if (texture.uv_width != texture.width || texture.uv_height != texture.height) {
            this.fail({
              message: `The texture ${texture.name} has a resolution (${texture.width}x${texture.height}) that does not match its UV size (${texture.uv_width}x${texture.uv_height}). Ensure that your pixel density is 64 for characters and 32 for props.`,
              buttons: [
                {
                  name: "Fix UV Size",
                  icon: "build",
                  click() {
                    updateUVSize(texture);
                    texture.select();
                  }
                }
              ]
            });
          }
        }
      }
    });
    uv_check.name = "Hytale UV Size";
    track(uv_check);
    let listener = Blockbench.on("display_model_stats", ({ stats }) => {
      if (!FORMAT_IDS.includes(Format.id)) return;
      let node_count = getModelNodes().length;
      stats.splice(0, 0, { label: "Nodes", value: node_count + " / " + MAX_NODE_COUNT });
    });
    track(listener);
  }

  // package.json
  var package_default = {
    name: "hytale-blockbench-plugin",
    version: "0.12.0",
    description: "Create models and animations for Hytale",
    main: "src/plugin.ts",
    type: "module",
    scripts: {
      build: "esbuild src/plugin.ts --bundle --loader:.png=dataurl --outfile=dist/hytale_plugin.js",
      dev: "esbuild src/plugin.ts --bundle --loader:.png=dataurl --outfile=dist/hytale_plugin.js --watch"
    },
    author: "JannisX11, Kanno",
    license: "GPL-3.0",
    dependencies: {
      "blockbench-types": "^5.2.1"
    },
    devDependencies: {
      esbuild: "^0.25.9"
    }
  };

  // src/photoshop_copy_paste.ts
  function setupPhotoshopTools() {
    let setting3 = new Setting("copy_paste_magenta_alpha", {
      name: "Copy-Paste with Magenta Alpha",
      description: "Copy image selections with magenta background and remove magenta when pasting to help transfer transparency to Photoshop",
      type: "toggle",
      category: "paint",
      value: false
    });
    track(setting3);
    let shared_copy = SharedActions.add("copy", {
      subject: "image_content_photoshop",
      condition: () => Prop.active_panel == "uv" && Modes.paint && UVEditor.texture && FORMAT_IDS.includes(Format.id) && setting3.value == true,
      priority: 2,
      run(event, cut) {
        let texture = UVEditor.texture;
        let selection = texture.selection;
        let { canvas, ctx, offset } = texture.getActiveCanvas();
        if (selection.override != null) {
          Clipbench.image = {
            x: offset[0],
            y: offset[1],
            frame: texture.currentFrame,
            data: ""
          };
        } else {
          let rect = selection.getBoundingRect();
          let copy_canvas = document.createElement("canvas");
          let copy_ctx = copy_canvas.getContext("2d");
          copy_canvas.width = rect.width;
          copy_canvas.height = rect.height;
          selection.maskCanvas(copy_ctx, [rect.start_x, rect.start_y]);
          copy_ctx.drawImage(canvas, -rect.start_x + offset[0], -rect.start_y + offset[1]);
          Clipbench.image = {
            x: rect.start_x,
            y: rect.start_y,
            frame: texture.currentFrame,
            data: ""
          };
          canvas = copy_canvas;
        }
        let canvas_copy_magenta = document.createElement("canvas");
        let copy_ctx_magenta = canvas_copy_magenta.getContext("2d");
        canvas_copy_magenta.width = canvas.width;
        canvas_copy_magenta.height = canvas.height;
        copy_ctx_magenta.fillStyle = "#ff00ff";
        copy_ctx_magenta.fillRect(0, 0, canvas.width, canvas.height);
        copy_ctx_magenta.drawImage(canvas, 0, 0);
        canvas = canvas_copy_magenta;
        Clipbench.image.data = canvas.toDataURL("image/png", 1);
        if (isApp) {
          let clipboard = requireNativeModule("clipboard");
          let img = nativeImage.createFromDataURL(Clipbench.image.data);
          clipboard.writeImage(img);
        } else {
          canvas.toBlob((blob) => {
            navigator.clipboard.write([
              new ClipboardItem({
                [blob.type]: blob
              })
            ]);
          });
        }
        if (cut) {
          SharedActions.runSpecific("delete", "image_content", event, { message: "Cut texture selection" });
        }
      }
    });
    track(shared_copy);
    let shared_paste = SharedActions.add("paste", {
      subject: "image_content_photoshop",
      condition: () => Prop.active_panel == "uv" && Modes.paint && UVEditor.texture && FORMAT_IDS.includes(Format.id) && setting3.value == true,
      priority: 2,
      run(event) {
        let texture = UVEditor.texture;
        async function loadFromDataUrl(data_url) {
          let frame = new CanvasFrame();
          await frame.loadFromURL(data_url);
          Undo.initEdit({ textures: [texture], bitmap: true });
          if (!texture.layers_enabled) {
            texture.flags.add("temporary_layers");
            texture.activateLayers(false);
          }
          let offset;
          if (Clipbench.image) {
            offset = [Math.clamp(Clipbench.image.x, 0, texture.width), Math.clamp(Clipbench.image.y, 0, texture.height)];
            offset[0] = Math.clamp(offset[0], 0, texture.width - frame.width);
            offset[1] = Math.clamp(offset[1], 0, texture.height - frame.height);
          }
          let old_frame = Clipbench.image?.frame || 0;
          if (old_frame || texture.currentFrame) {
            offset[1] += texture.display_height * ((texture.currentFrame || 0) - old_frame);
          }
          let layer = new TextureLayer({ name: "pasted", offset }, texture);
          let image_data = frame.ctx.getImageData(0, 0, frame.width, frame.height);
          for (let i = 0; i < image_data.data.length; i += 4) {
            if (image_data.data[i] == 255 && image_data.data[i + 1] == 0 && image_data.data[i + 2] == 255) {
              image_data.data[i + 0] = 0;
              image_data.data[i + 1] = 0;
              image_data.data[i + 2] = 0;
              image_data.data[i + 3] = 0;
            }
          }
          layer.setSize(frame.width, frame.height);
          layer.ctx.putImageData(image_data, 0, 0);
          if (!offset) layer.center();
          layer.addForEditing();
          layer.setLimbo();
          texture.updateChangesAfterEdit();
          Undo.finishEdit("Paste into texture");
          if (Toolbox.selected.id != "selection_tool") BarItems.move_layer_tool.select();
          updateInterfacePanels();
          BARS.updateConditions();
        }
        if (isApp) {
          let clipboard = requireNativeModule("clipboard");
          var image = clipboard.readImage().toDataURL();
          loadFromDataUrl(image);
        } else {
          navigator.clipboard.read().then((content) => {
            if (content && content[0] && content[0].types.includes("image/png")) {
              content[0].getType("image/png").then((blob) => {
                let url = URL.createObjectURL(blob);
                loadFromDataUrl(url);
              });
            }
          }).catch(() => {
          });
        }
      }
    });
    track(shared_paste);
  }

  // src/texture_paste.ts
  function getViewCenterOffset(texture, width, height) {
    let viewport = UVEditor.vue.$refs.viewport;
    let uv_frame = UVEditor.vue.$refs.frame;
    if (!viewport?.clientWidth || !uv_frame) return;
    let view_rect = viewport.getBoundingClientRect();
    let frame_rect = uv_frame.getBoundingClientRect();
    let pixel_size = UVEditor.inner_width / texture.width;
    let center_x = (view_rect.left + viewport.clientLeft + viewport.clientWidth / 2 - frame_rect.left) / pixel_size;
    let center_y = (view_rect.top + viewport.clientTop + viewport.clientHeight / 2 - frame_rect.top) / pixel_size;
    return [
      Math.clamp(Math.round(center_x - width / 2), 0, texture.width - width),
      Math.clamp(Math.round(center_y - height / 2), 0, texture.display_height - height) + (texture.currentFrame || 0) * texture.display_height
    ];
  }
  function setupTexturePaste() {
    let center_on = null;
    let shared_paste = SharedActions.add("paste", {
      subject: "image_content_view_center",
      condition: () => Prop.active_panel == "uv" && Modes.paint && UVEditor.texture && isHytaleFormat(),
      priority: 3,
      run(event) {
        let in_place = !!event && BarItems.paste.keybind.additionalModifierTriggered(event, "multiple");
        center_on = in_place ? null : UVEditor.texture;
        SharedActions.runSpecific("paste", "image_content_photoshop", event) || SharedActions.runSpecific("paste", "image_content", event);
      }
    });
    let finish_listener = Blockbench.on("finish_edit", ({ message }) => {
      if (message != "Paste into texture" || !center_on) return;
      let texture = center_on;
      center_on = null;
      let layer = texture.selected_layer;
      if (!(layer instanceof TextureLayer) || !layer.in_limbo) return;
      let offset = getViewCenterOffset(texture, layer.width, layer.height);
      if (!offset) return;
      layer.offset[0] = offset[0];
      layer.offset[1] = offset[1];
      texture.updateLayerChanges();
    });
    track(shared_paste, finish_listener);
  }

  // src/pivot_marker.ts
  var ThickLineAxisHelper = class ThickLineAxisHelper2 extends THREE.LineSegments {
    constructor(size = 1) {
      let a = 0.04, b = 0.025;
      let vertices = [
        0,
        a,
        0,
        size,
        a,
        0,
        0,
        0,
        b,
        size,
        0,
        b,
        0,
        0,
        -b,
        size,
        0,
        -b,
        0,
        0,
        a,
        0,
        size,
        a,
        b,
        0,
        0,
        b,
        size,
        0,
        -b,
        0,
        0,
        -b,
        size,
        0,
        a,
        0,
        0,
        a,
        0,
        size,
        0,
        b,
        0,
        0,
        b,
        size,
        0,
        -b,
        0,
        0,
        -b,
        size
      ];
      let geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
      let material = new THREE.LineBasicMaterial({ vertexColors: true });
      super(geometry, material);
      this.updateColors();
      material.transparent = true;
      material.depthTest = false;
      this.renderOrder = 800;
    }
    updateColors() {
      let colors = [
        ...gizmo_colors.r.toArray(),
        ...gizmo_colors.r.toArray(),
        ...gizmo_colors.r.toArray(),
        ...gizmo_colors.r.toArray(),
        ...gizmo_colors.r.toArray(),
        ...gizmo_colors.r.toArray(),
        ...gizmo_colors.g.toArray(),
        ...gizmo_colors.g.toArray(),
        ...gizmo_colors.g.toArray(),
        ...gizmo_colors.g.toArray(),
        ...gizmo_colors.g.toArray(),
        ...gizmo_colors.g.toArray(),
        ...gizmo_colors.b.toArray(),
        ...gizmo_colors.b.toArray(),
        ...gizmo_colors.b.toArray(),
        ...gizmo_colors.b.toArray(),
        ...gizmo_colors.b.toArray(),
        ...gizmo_colors.b.toArray()
      ];
      this.geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    }
  };
  ThickLineAxisHelper.prototype.constructor = ThickLineAxisHelper;
  var CustomPivotMarker = class {
    original_helpers;
    constructor() {
      this.original_helpers = Canvas.pivot_marker.children.slice();
      let [helper1, helper2] = this.original_helpers;
      let helper1_new = new ThickLineAxisHelper(1);
      let helper2_new = new ThickLineAxisHelper(1);
      helper1_new.rotation.copy(helper1.rotation);
      helper2_new.rotation.copy(helper2.rotation);
      Canvas.pivot_marker.children.empty();
      Canvas.pivot_marker.add(helper1_new, helper2_new);
    }
    delete() {
      Canvas.pivot_marker.children.empty();
      Canvas.pivot_marker.add(...this.original_helpers);
    }
  };
  var GroupPivotIndicator = class {
    dot;
    listener;
    cameraListener;
    setting;
    constructor() {
      this.setting = new Setting("show_group_pivot_indicator", {
        name: "Show Group Pivot Indicator",
        description: "Show a dot in Edit mode indicating the rotation pivot point for animations",
        category: "preview",
        type: "toggle",
        value: true
      });
      let geometry = new THREE.SphereGeometry(0.65, 12, 12);
      let material = new THREE.MeshBasicMaterial({
        color: this.getAccentColor(),
        transparent: true,
        opacity: 0.9,
        depthTest: false
      });
      this.dot = new THREE.Mesh(geometry, material);
      this.dot.renderOrder = 900;
      this.dot.visible = false;
      Canvas.scene.add(this.dot);
      Canvas.gizmos.push(this.dot);
      this.listener = Blockbench.on("update_selection", () => this.update());
      this.cameraListener = Blockbench.on("update_camera_position", () => this.updateScale());
      this.update();
    }
    updateScale() {
      if (!this.dot.visible) return;
      let scale = Preview.selected.calculateControlScale(this.dot.position) || 0.8;
      this.dot.scale.setScalar(scale * 0.7);
    }
    getAccentColor() {
      let cssColor = getComputedStyle(document.body).getPropertyValue("--color-accent").trim();
      return new THREE.Color(cssColor || "#3e90ff");
    }
    update() {
      if (!this.setting.value) {
        this.dot.visible = false;
        return;
      }
      if (Modes.paint) {
        this.dot.visible = false;
        return;
      }
      let group = this.getRelevantGroup();
      if (!group) {
        this.dot.visible = false;
        return;
      }
      this.dot.material.color.copy(this.getAccentColor());
      let mesh = group.mesh;
      if (mesh) {
        let worldPos = new THREE.Vector3();
        mesh.getWorldPosition(worldPos);
        this.dot.position.copy(worldPos);
        this.dot.visible = true;
        this.updateScale();
      } else {
        this.dot.visible = false;
      }
    }
    getRelevantGroup() {
      let sel = Outliner.selected[0];
      if (!sel) return null;
      while (sel.parent instanceof OutlinerNode && sel.parent.selected) {
        sel = sel.parent;
      }
      if (sel instanceof Group) {
        return sel;
      }
      if (sel.parent instanceof Group) {
        return sel.parent;
      }
      return null;
    }
    delete() {
      Canvas.scene.remove(this.dot);
      this.dot.geometry.dispose();
      this.dot.material.dispose();
      this.listener.delete();
      this.cameraListener.delete();
      this.setting.delete();
    }
  };

  // src/outliner_filter.ts
  var HIDDEN_CLASS = "hytale_attachment_hidden";
  var attachmentsHidden = false;
  var visibilityUpdatePending = false;
  function scheduleVisibilityUpdate() {
    if (!attachmentsHidden || visibilityUpdatePending) return;
    visibilityUpdatePending = true;
    requestAnimationFrame(() => {
      visibilityUpdatePending = false;
      applyOutlinerVisibility();
    });
  }
  function getAttachmentUUIDs() {
    let uuids = [];
    if (!Collection.all?.length) return uuids;
    for (let collection of Collection.all) {
      for (let child of collection.getChildren()) {
        uuids.push(child.uuid);
        if ("children" in child && Array.isArray(child.children)) {
          collectChildUUIDs(child, uuids);
        }
      }
    }
    return uuids;
  }
  function collectChildUUIDs(parent, uuids) {
    for (let child of parent.children) {
      if (child instanceof OutlinerNode) {
        uuids.push(child.uuid);
        if ("children" in child && Array.isArray(child.children)) {
          collectChildUUIDs(child, uuids);
        }
      }
    }
  }
  function applyOutlinerVisibility() {
    if (!isHytaleFormat()) return;
    const outlinerNode = Panels.outliner?.node;
    if (!outlinerNode) return;
    if (!attachmentsHidden) {
      outlinerNode.querySelectorAll(`.${HIDDEN_CLASS}`).forEach((el) => {
        el.classList.remove(HIDDEN_CLASS);
      });
      for (let collection of Collection.all ?? []) {
        for (let child of collection.getChildren()) {
          unlockRecursive(child);
        }
      }
      return;
    }
    const uuids = getAttachmentUUIDs();
    for (let uuid of uuids) {
      let node = outlinerNode.querySelector(`[id="${uuid}"]`);
      if (node) {
        node.classList.add(HIDDEN_CLASS);
      }
      let element = OutlinerNode.uuids[uuid];
      if (element) {
        element.locked = true;
      }
    }
  }
  function unlockRecursive(node) {
    node.locked = false;
    if ("children" in node && Array.isArray(node.children)) {
      for (let child of node.children) {
        if (child instanceof OutlinerNode) {
          unlockRecursive(child);
        }
      }
    }
  }
  function setupOutlinerFilter() {
    let style = Blockbench.addCSS(`
		.outliner_node.${HIDDEN_CLASS} {
			display: none !important;
		}
		/* Lock overlay on attachment toggle when active */
		.tool[toolbar_item="toggle_attachment_editing"].enabled .fa-paperclip::after {
			content: "lock";
			font-family: "Material Icons";
			font-size: 14px;
			position: absolute;
			bottom: -1px;
			right: -3px;
			text-shadow:
				-1.5px -1.5px 0 var(--color-accent),
				1.5px -1.5px 0 var(--color-accent),
				-1.5px 1.5px 0 var(--color-accent),
				1.5px 1.5px 0 var(--color-accent),
				0px -1.5px 0 var(--color-accent),
				0px 1.5px 0 var(--color-accent),
				-1.5px 0px 0 var(--color-accent),
				1.5px 0px 0 var(--color-accent);
		}
		.tool[toolbar_item="toggle_attachment_editing"] .fa-paperclip {
			position: relative;
		}
	`);
    StateMemory.init("hytale_attachments_hidden", "boolean");
    attachmentsHidden = StateMemory.get("hytale_attachments_hidden") ?? false;
    let toggle = new Toggle("toggle_attachment_editing", {
      name: "Toggle Attachment Editing",
      description: "Lock or unlock attachment elements for editing",
      icon: "fa-paperclip",
      category: "view",
      condition: { formats: FORMAT_IDS },
      default: attachmentsHidden,
      onChange(value) {
        attachmentsHidden = value;
        StateMemory.set("hytale_attachments_hidden", value);
        applyOutlinerVisibility();
      }
    });
    let outlinerPanel = Panels.outliner;
    if (outlinerPanel && outlinerPanel.toolbars.length > 0) {
      outlinerPanel.toolbars[0].add(toggle, -1);
    }
    let hookFinishedEdit = Blockbench.on("finished_edit", scheduleVisibilityUpdate);
    let hookSelectMode = Blockbench.on("select_mode", scheduleVisibilityUpdate);
    let hookSelection = Blockbench.on("update_selection", scheduleVisibilityUpdate);
    if (attachmentsHidden) {
      setTimeout(applyOutlinerVisibility, 100);
    }
    track(toggle, hookFinishedEdit, hookSelectMode, hookSelection, style, {
      delete() {
        Panels.outliner?.node?.querySelectorAll(`.${HIDDEN_CLASS}`).forEach((el) => {
          el.classList.remove(HIDDEN_CLASS);
        });
      }
    });
  }

  // src/uv_outline.ts
  var UV_OUTLINE_CSS = `
body.hytale-format[mode=edit] #uv_frame .uv_resize_corner,
body.hytale-format[mode=edit] #uv_frame .uv_resize_side,
body.hytale-format[mode=edit] #uv_frame #uv_scale_handle,
body.hytale-format[mode=edit] #uv_frame #uv_selection_frame {
    display: none;
}

body.hytale-format #uv_frame.overlay_mode {
    --uv-line-width: 2px;
}
body.hytale-format #uv_frame.overlay_mode .cube_uv_face {
    border-color: transparent !important;
}
body.hytale-format #uv_frame.overlay_mode .cube_uv_face::before {
    content: '';
    position: absolute;
    top: -1px;
    left: -1px;
    right: -1px;
    bottom: -1px;
    border: 1px solid var(--color-text);
    pointer-events: none;
}
body.hytale-format #uv_frame.overlay_mode .cube_uv_face.selected:not(.unselected) {
    outline: none;
}

body.hytale-uv-outline-only #uv_frame {
    --color-uv-background: transparent;
    --color-uv-background-hover: transparent;
}
body.hytale-uv-outline-only #uv_frame .cube_uv_face {
    border-color: transparent !important;
}
body.hytale-uv-outline-only #uv_frame .cube_uv_face::before {
    content: '';
    position: absolute;
    top: -1px;
    left: -1px;
    right: -1px;
    bottom: -1px;
    border: 1px solid var(--color-text);
    pointer-events: none;
}
body.hytale-uv-outline-only #uv_frame .cube_uv_face:hover::before {
    border-color: var(--color-accent);
}
body.hytale-uv-outline-only #uv_frame:not(.overlay_mode) .cube_uv_face.selected:not(.unselected)::before {
    top: -2px;
    left: -2px;
    right: -2px;
    bottom: -2px;
    border-width: 4px;
    border-color: var(--color-accent);
}
body.hytale-uv-outline-only #uv_frame .mesh_uv_face polygon {
    stroke-width: 1px;
}
body.hytale-uv-outline-only #uv_frame:not(.overlay_mode) .mesh_uv_face.selected polygon {
    stroke-width: 2px;
}
body.hytale-uv-outline-only #uv_frame .selection_rectangle {
    background-color: transparent;
}
body.hytale-uv-outline-only #uv_frame .cube_uv_face:not(.unselected)::before {
    border-color: var(--color-accent);
}
`;
  function updateHytaleFormatClass() {
    document.body.classList.toggle("hytale-format", isHytaleFormat());
  }
  function setupUVOutline() {
    const style = Blockbench.addCSS(UV_OUTLINE_CSS);
    track(style);
    const setting3 = new Setting("uv_outline_only", {
      name: "UV Outline Only",
      description: "Show only outlines for UV faces instead of filled overlays",
      category: "edit",
      value: false,
      onChange(value) {
        document.body.classList.toggle("hytale-uv-outline-only", value);
      }
    });
    track(setting3);
    const selectProjectListener = Blockbench.on("select_project", updateHytaleFormatClass);
    track(selectProjectListener);
    document.body.classList.toggle("hytale-uv-outline-only", settings.uv_outline_only?.value ?? true);
    updateHytaleFormatClass();
  }

  // src/references/player.json
  var player_default = {
    texture_size: [256, 128],
    cubes: [
      {
        position: [-12.74, 45.10128, -8.82],
        size: [25.48, 11.79744, 17.64],
        faces: {
          north: { uv: [68, 115, 94, 127] },
          east: { uv: [50, 115, 68, 127] },
          south: { uv: [24, 115, 50, 127] },
          west: { uv: [6, 115, 24, 127] },
          up: { uv: [216, 83, 242, 101] },
          down: { uv: [216, 101, 242, 119] }
        }
      },
      {
        position: [-13, 55, -9],
        size: [26, 16, 18],
        faces: {
          north: { uv: [68, 99, 94, 115] },
          east: { uv: [50, 99, 68, 115] },
          south: { uv: [24, 99, 50, 115] },
          west: { uv: [6, 99, 24, 115] },
          up: { uv: [52, 58, 78, 76] },
          down: { uv: [52, 58, 78, 76] }
        }
      },
      {
        position: [-13.72, 68.22, -9.5],
        size: [27.44, 21.56, 19],
        faces: {
          north: { uv: [71, 77, 99, 99] },
          east: { uv: [51, 77, 71, 99] },
          south: { uv: [23, 77, 51, 99] },
          west: { uv: [3, 77, 23, 99] },
          up: { uv: [23, 57, 51, 77] },
          down: { uv: [51, 57, 79, 77] }
        }
      },
      {
        position: [-15, 93, -13],
        size: [30, 28, 28],
        faces: {
          north: { uv: [86, 28, 116, 56] },
          east: { uv: [58, 28, 86, 56] },
          south: { uv: [28, 28, 58, 56] },
          west: { uv: [0, 28, 28, 56] },
          up: { uv: [28, 0, 58, 28] },
          down: { uv: [58, 0, 88, 28] }
        }
      },
      {
        position: [-7.5, 85.04378, -5.5],
        size: [15, 17.91244, 11],
        faces: {
          north: { uv: [106, 63, 121, 76] },
          east: { uv: [95, 63, 106, 76] },
          south: { uv: [80, 63, 95, 76] },
          west: { uv: [95, 63, 106, 76] },
          down: { uv: [30, 63, 45, 74] }
        }
      },
      {
        position: [-20.10255, 68.71157, -7.1452],
        size: [7.84, 20, 12],
        origin: [-16.18255, 78.71157, -1.1452],
        rotation: [0.6131, -6.9732, -5.0374],
        faces: {
          north: { uv: [149, 12, 157, 32] },
          east: { uv: [137, 12, 149, 32] },
          south: { uv: [129, 12, 137, 32] },
          west: { uv: [117, 12, 129, 32] },
          up: { uv: [129, 12, 117, 4] },
          down: { uv: [137, 0, 145, 12] }
        }
      },
      {
        position: [-21.73964, 52.77981, -7.33636],
        size: [8, 16, 12],
        origin: [-17.73964, 60.77981, -1.33636],
        rotation: [0.6131, -6.9732, -5.0374],
        faces: {
          north: { uv: [149, 32, 157, 48] },
          east: { uv: [137, 32, 149, 48] },
          south: { uv: [129, 32, 137, 48] },
          west: { uv: [117, 32, 129, 48] },
          up: { uv: [149, 26, 157, 38] },
          down: { uv: [129, 26, 137, 38] }
        }
      },
      {
        position: [-23.86423, 41.82928, -8.47444],
        size: [10, 12, 14],
        origin: [-18.86423, 47.82928, -1.47444],
        rotation: [0.6131, -6.9732, -5.0374],
        faces: {
          north: { uv: [165, 48, 155, 60] },
          east: { uv: [141, 48, 155, 60] },
          south: { uv: [131, 48, 141, 60] },
          west: { uv: [117, 48, 131, 60] },
          up: { uv: [118, 33, 128, 47] },
          down: { uv: [155, 70, 141, 60] }
        }
      },
      {
        position: [20.10255, 68.71157, -7.1452],
        size: [-7.84, 20, 12],
        origin: [16.18255, 78.71157, -1.1452],
        rotation: [0.6131, 6.9732, 5.0374],
        faces: {
          north: { uv: [149, 12, 157, 32] },
          east: { uv: [137, 12, 149, 32] },
          south: { uv: [129, 12, 137, 32] },
          west: { uv: [117, 12, 129, 32] },
          up: { uv: [129, 12, 117, 4] },
          down: { uv: [137, 0, 145, 12] }
        }
      },
      {
        position: [21.73964, 52.77982, -7.33636],
        size: [-8, 16, 12],
        origin: [17.73964, 60.77982, -1.33636],
        rotation: [0.6131, 6.9732, 5.0374],
        faces: {
          north: { uv: [149, 32, 157, 48] },
          east: { uv: [137, 32, 149, 48] },
          south: { uv: [129, 32, 137, 48] },
          west: { uv: [117, 32, 129, 48] },
          up: { uv: [149, 26, 157, 38] },
          down: { uv: [129, 26, 137, 38] }
        }
      },
      {
        position: [23.86423, 41.82928, -8.47444],
        size: [-10, 12, 14],
        origin: [18.86423, 47.82928, -1.47444],
        rotation: [0.6131, 6.9732, 5.0374],
        faces: {
          north: { uv: [165, 48, 155, 60] },
          east: { uv: [141, 48, 155, 60] },
          south: { uv: [131, 48, 141, 60] },
          west: { uv: [117, 48, 131, 60] },
          up: { uv: [118, 33, 128, 47] },
          down: { uv: [155, 70, 141, 60] }
        }
      },
      {
        position: [-12.40001, 29, -5],
        size: [9.8, 20, 12],
        origin: [-7.50001, 39, 1],
        rotation: [0, -2.1999, 0],
        faces: {
          north: { uv: [155, 77, 145, 97] },
          east: { uv: [133, 77, 145, 97] },
          south: { uv: [123, 77, 133, 97] },
          west: { uv: [111, 77, 123, 97] },
          down: { uv: [123, 93, 133, 105] }
        }
      },
      {
        position: [-12.50001, 5, -5],
        size: [10, 24, 12],
        origin: [-7.50001, 17, 1],
        rotation: [0, -2.1999, 0],
        faces: {
          north: { uv: [145, 97, 155, 121] },
          east: { uv: [133, 97, 145, 121] },
          south: { uv: [123, 97, 133, 121] },
          west: { uv: [111, 97, 123, 121] },
          up: { uv: [123, 85, 133, 97] },
          down: { uv: [221, 37, 209, 27] }
        }
      },
      {
        position: [-14.22678, 0.2, -6.50147],
        size: [13.3, 7.6, 19],
        origin: [-7.57678, 4, 2.99853],
        rotation: [0, -2.1999, 0],
        faces: {
          north: { uv: [215, 55, 223, 41] },
          east: { uv: [223, 33, 243, 41] },
          south: { uv: [251, 55, 243, 41] },
          west: { uv: [223, 55, 243, 63] },
          up: { uv: [243, 55, 223, 41] },
          down: { uv: [223, 77, 243, 63] }
        }
      },
      {
        position: [12.4, 29, -5],
        size: [-9.8, 20, 12],
        origin: [7.5, 39, 1],
        rotation: [0, 2.1999, 0],
        faces: {
          north: { uv: [190, 77, 200, 97] },
          east: { uv: [178, 77, 190, 97] },
          south: { uv: [168, 77, 178, 97] },
          west: { uv: [156, 77, 168, 97] },
          down: { uv: [168, 105, 178, 93] }
        }
      },
      {
        position: [12.5, 5, -5],
        size: [-10, 24, 12],
        origin: [7.5, 17, 1],
        rotation: [0, 2.1999, 0],
        faces: {
          north: { uv: [190, 97, 200, 121] },
          east: { uv: [178, 97, 190, 121] },
          south: { uv: [178, 97, 168, 121] },
          west: { uv: [156, 97, 168, 121] },
          up: { uv: [178, 86, 168, 98] },
          down: { uv: [221, 37, 209, 27] }
        }
      },
      {
        position: [14.22677, 0.2, -6.50147],
        size: [-13.3, 7.6, 19],
        origin: [7.57677, 4, 2.99853],
        rotation: [0, 2.1999, 0],
        faces: {
          north: { uv: [215, 24, 223, 10] },
          east: { uv: [223, 2, 243, 10] },
          south: { uv: [251, 24, 243, 10] },
          west: { uv: [223, 24, 243, 32] },
          up: { uv: [243, 24, 223, 10] },
          down: { uv: [223, 77, 243, 63] }
        }
      }
    ]
  };

  // src/references/player.png
  var player_default2 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAQAAAACACAYAAADktbcKAAADDElEQVR4nOzdMW7TUBzH8YfUC3TqkqEbC1eAjYtE4gBRzhHlAJVyChbW9AZMIDEwREKwWOICoCAVqRKlcWw/2/l9PkuntnFTffMS+/19VSpbr9e/ygiapilj2O12L8rMbbfb/z5nq9Vq9seY6qoAsQQARtL3aniz2bReiQkABBOAC9T2leWcVw4ugwBAMAGAYAIAwQQAggkABBMAGMhzV1DW/n3/umJTACCYAND5lart99s7MB0CAMEEAIIJAAQTAAgmABBMACCYAEAwAYBgAgDBBACCCQAEEwAYyHN7HkwFBkYlABBMAKCjOW+Hvqp9r77FYlESPBxn7akw9trThhUABBMACCYAEEwAYCRTuCejAMBIXAgEjEoAIJgAQDABgI7mfPGVAEAwAYBgAgDBBAAG4vbgwKQJAAQTAAgmABBMACCYAEAwAaAcDoc/X2vNazzndBXDEAAIJgAQTAAgmABAMAGAYAIAwQQABjKL24NPYTY5MI5BVwCXfuNRF6wwd94CQDABgGACcIGG/lxnuVye9dZut9t5yzQxAgDBBACCCUBHXSa/PmzDPUWXMxzOVkxT0zRlbAIAwQQAggkABBMACCYAEEwAIJgA0Jor+i6HAEAwAYBgAgDBBACCCQAEE4CObLRhzh798/Y9w6/2jL42u+tOMfUZg22fr1OPp+3f8dSfezy+OT7mcsGsACCYAEAwAYBgAgDBBACCCQAM6PWbd1XujnW/vzvrbIUAQDABgGACAMEEAIIJAAQTAAgmABBMACCYAEAwAYBgAgDBBACCCQAEEwAIJgAQ7FEANpvN3z3FfUwIPk5qrTVZt6+JwLUer3HiTIEVAAQTABjQl0/7MmUCAMEEAIIJAAQTAAgmABBMACCYAEAwAYBgAgDBBACCCQAEEwAIJgAQ7MkAfHj/sfTh+uZnqaH5/rX0odbjhSmwAoBgAgDBBACCCQAM6NuPz5Oe/SgAEOzJOr16+bbzVOCj65vbUkN/ZwFuSw33+ztTgRmdFQAEEwAIJgAQTAAgmABAMJ9EQ7DfAAAA//+uHsCBAAAABklEQVQDADCBnIyfROhlAAAAAElFTkSuQmCC";

  // src/references/default.json
  var default_default = {
    fov: 70,
    preview_models: [
      {
        id: "hytale_default",
        texture: "hytale/default/default.png",
        texture_size: [32, 32],
        prefabs: {
          grass_block: {
            position: [-8, 0, -8],
            size: [16, 16, 16],
            faces: {
              north: { uv: [0, 16, 16, 32] },
              south: { uv: [0, 16, 16, 32] },
              east: { uv: [0, 16, 16, 32] },
              west: { uv: [0, 16, 16, 32] },
              up: { uv: [0, 0, 16, 16] },
              down: { uv: [16, 16, 32, 32] }
            }
          }
        },
        cubes: [
          {
            prefab: "grass_block",
            offset: [0, -1, 0],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [-1, -1, 0],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [1, -1, 1],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [1, -1, 0],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [1, -1, -1],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [0, -1, 1],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [-1, -1, -1],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [0, -1, -1],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [-1, -1, 1],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [2, -1, 0],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [2, -1, 1],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [2, -1, -1],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [-2, -1, -1],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [-2, -1, 0],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [-2, -1, 1],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [0, -1, -2],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [-1, -1, -2],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [1, -1, -2],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [-1, -1, 2],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [1, -1, 2],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [0, -1, 2],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [3, -2, 0],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [3, -2, 1],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [3, -2, -1],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [-3, -2, -1],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [-3, -2, 0],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [-3, -2, 1],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [0, -2, -3],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [-1, -2, -3],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [1, -2, -3],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [-1, -2, 3],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [1, -2, 3],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [0, -2, 3],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [2, -2, -2],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [-2, -2, 2],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [2, -2, 2],
            offset_space: "block"
          },
          {
            prefab: "grass_block",
            offset: [-2, -2, -2],
            offset_space: "block"
          }
        ]
      }
    ]
  };

  // src/references/default/default.png
  var default_default2 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAAXNSR0IB2cksfwAAAARnQU1BAACxjwv8YQUAAAAgY0hSTQAAeiYAAICEAAD6AAAAgOgAAHUwAADqYAAAOpgAABdwnLpRPAAAAAZiS0dEALoAqQCd+yMi3AAAAAlwSFlzAAALEwAACxMBAJqcGAAAFvpJREFUeNrNm8uSJEuSlj9VM3P3iMhLVXWd06e76QszLFixBZbsZ8U7sOdheBDegAUiICxmMdIIm0Fgmp7uPre6ZcbF3c1UlYV5ZNY53YIIq6oUyaqKigg3NzVV/X/9VV3+7X/4WQAMU2BzkFUot4oSjPcFX4Pv/nHBQ3j1WhkPmVYD9+D83YqrArB/kQCQCMwgJZhXuH+ZWU6N04NTdkoZBE3C5WTMR+c//vtvhU/4k9fZiHDsAtMoXJrw+F6JENK7xpACr44BoKyLM4zKfHYAyiQMoyCp78MN1oeKiaD7giOkXeb0pqGLM+ag7JVpFMT55D85LJh2yu3LfoKnN/3kRjWW2YmbwuFOISlmYIvhNRAJhruMtSBECAsA5reVyxKkBH52lklZL85qQjQlqWNHZ7kobvIZGKBkHk6O7oVXrxL5LIzHlSLB7kZIpTLeDNjiNAOvxjD2G5ck0AJvgTnMj8Z8EUyUQYNsjXBlrjAkYQVe/nxkKPD+XeP0GJ/cADqkoGThw/fOh8dA6aenCubQqhItGO4KmhJO4fKusS5BHnr8t8WoR+Myw7hXhgE8IBdFVKk1WBfnkJ3lWJEEL15mvvpF/vQGuHul7PeCDsrxndGqMewy020hHzLNhPnitEujjIoqVE1cVghVhkPCZmdZ4dXrRB5hGKA2YX+bmGfncnJ++pUw7RW7OLRAEqQin4EHTAoCKYOIMA3CODp5UHY3ide/GrmcnGV23Bq3rwvTJKxVwAzJQpXM/U8zZPAaRCiqwvd/qrz/ztjvBFtgGPuij28rtOi/n9oAbTYkHBU43Cn7F4m8S2gRdgPkHHz565Hzg3P5YMynSsowpuD0YIjDzUslZWE5Qq39wsMALsLuoAwZ6tzIg/DyZwNl6mjS6qeHgbysoEnI5tzcJE6PlZu7QqvG49FpLVhbgiFznp2zB7c7uH+diID5saGD8uHbCqpkCfa3gi3GIpDEEATPwunBWMTY32daM6J9ehjUaEZSZ9xDKUK44uaUfcLXxjoHvjSkGfspMG+Mk1IXZ704ZpAn5e6rEXHn7otC1sDnYBiDvFOG24wMiWVRjsfgw3eVVsHsM+ABmpQyKWVMvHljxNI4VufFzyZSUXYSmCsNwc0xD95+25iGfoFmQv3WuH0l5EE5PgrrGijKpMEwKpphd0hcxuD9G6OZkC4NzenTG8DORp2DXBrjmKi5J7F3v1/R4qRdhtlgDdbaE6aqkHeCzY6Kk1R5/12gIkRUSgIPoTUle+AVvAW7Q2JdM8vRMFdk/Qw8AEDd8QVqM2Lj9mENVaU+OBaw1sBxEsK0C8YpYUWwxTEzFEEC7l8lLktwOYMtztyUKQXjQRiA6aAsR+vkKT59DOS0T9h5Y/oFhp1QV0d3BdFAm2BzcGrB3aSkJIwHIWXBLAh3CBjHYPeTHVN2QhzCWY+BNueyBpezU2fvDCsrORmsnwEVHkaBMXM5NtyDujrDPiMCKStWjaUZP7nt7l+KMAzC2oz50RERUoLdfWHMzvGD9SSaYCGICKZB8FBOj42cE7t9QErE+hl4wLV03d1k6tqxub5rNAxcefXlwLAvmBn10qjA8X3QWjAMkHeJlHvYvPljJY+CN4foMKkJsgZpEKZJe/avQjaQzyIJtgC6K55bYE1xYFBIKrz/du3UtgriQtkLt/vMenFO7xsRQdVgOTmpBPvbxMP3Ri5OSkERIe+6jhDh2BLU2ZH86d2/54BBGXcJScIuMr/7x5mdwH5f0BTUOfAAcScNQrhQZ0dLsLsV6hKMu8R6MqwoqSTKZNjZKSKkfWK6yVweG/XsRDhJBHXI+8+gFljfVx7/NPP+jwsiwq9+ueP+VaHslGFfGG9KJ0cI403qNYM7inJ4MZCKEA7Ti4y6YzUQUY5z4KpMN4nLY2M5O4srhmIiNA/Wh09PBZUCaZ843CvLqeLNKWOiTImUhDIqt68LIoJbgAfzOSAckUCLEmGsi2NNOH1oaBGaJawF56PRZlhNMBHKTrl5XTjc6+cRArubXpPnqf9dFyNloTU4v9tK4NTTRF1gOVbS0FWePCnuQVsEzUJoh8b1g/HqtbDOwXpylgopCfe3Pa8AnI9B888ABmUq5AQi4B6UMeHmzG8rCiyzEQYKsASqQlLQIpzfN8ZREQ/W2fCACCGrMB4SS3XaKkRzbl4lpp1QxsT77yrzHAyfQSJUMcOq8/j9yvs/LrS5oSpMd2kra5Vhp5S94mmDs81rRGCZA00JGRLTDiLg/aMzn53bu0IpXfjwZuQivH1rXC7blyU+Dxg0C84PxjUqJSvrQ+NydvYZ8pAxc8Z9IaLfdFsdTUJ1oVWYq6ClcP8F3FwqQVd9yhiYKRbB3OD41sk5KCko+unzQK6zs5ydCKHcCPPZQBVbHSmZdmlIClrtmx730stYgWWFm3sFd9JFOJ6duQl3txmb4fQApWSgYTMs237LoOQhKLvPwgCBCIx7IQ1Km53zg+HWN2wkRoHdrdKWoK2GJiGpUFWpVRgGZX8ILgs8PkLzYJ+6i7tDykJUx1Znt5euB2ZB+QxCQN3RnNC9Ug0MoZ6dRCBJaC2oa8NF0ayUIWOrMewSw5YkRQVVZTcYZrDMQjk4+0nY7RW3xPk9gJMKJIKosMyfgQdESUhywgWpwmURpqyMauxeF9YleHiEgzSGA4RAnZ3laAy3BatBvQRlB7kILLCfgsNOONxlUoK6OlkFmaTr5R4sM72S/NQo4C745olmgUQXNNNNIehKzhdfCJdT7wf2dphSPfHu65Wkxum9Mz8GZsKUe/Ez3RUAHr6uzEejeQ+1NCbKvnB4+el7Ak+CSGuJFA3zhLizLDCfjGFSpvtMUnjx00JbjISTsiARlEk5Pgg6CKdToMmJBEUCDWf+0JllGjqkHt82zAMV5eargd2L/BmEgHa5Cu+K7vhCEXNaVZaLcb4Yu9vC4WYTQVoQFhzuhbaCm+Deeb87FAKS8nh0OBv5kLtk7o6qECF4OJcPwZA/A1l8E29AIauQs5DGxN1ha2ufnToHJ4eb217dASynZzFDVcjJ2N1kLuduFK0NPWSGUVivDDJBDoBEc6PWz4AKf/jDjKrSPJgXQ4DbQyINXbq+xr0EPGqACyGd8bkHSoPUGyRvpSc7gMtitObs993Nr59PWxu9tZ4T/t3f/CaSPBtirq1n2o8QUiQRV/3wxzYLUE2kvHWnVwfvBv/4o5oTYVCGjLvRats8QOD9h5X9LuMWVA/KquynoIzw9R9XanOmUXjxsvDmTZdyj7NTMhx2mddfFiKch/fG49q4vR1RFWoLwpw8CPMCdTWGnHjaXRLcBfR5t1PJrBV827Bqwt1g89LrV2PjrYIjH6HpYUycLl3euxZeAN4MkYRZwzdbppzQ49lwD5ba/9cW5937lW//sHB6NFIKTgvYVrrf3BYetu+oCK06X/9hoS799K3BPBsioAKPp0pbA2vOMhuPx5XHYyVntrZ660bYfqrBNPaNtxbPm7+6bNHedcaR7Y1wcO/GtAiGIT9tXnWT3Rw8upR39STzRm6132xWxena/eViiAbnc8MaHEZ4d+wWePlixAJKEkp6vvEwYakOAutqRHR3XxbBQmgfCaC5KBbC8bQylR4iFtC2nOCJvvHN/fMUJBHmxbak+0Mx9WqklBPuQknPB5YSRCRcA6F3skiKSPe2HCGUrOQsSFLa6k+VYPOgqaMteLwYb4/G4+WynVRgm5sNY8JCWZe1d5qTUJvjftURjNqcXJT9PuMRrKtvG4+PDJNwd5Y1NhcV5lbJoSiwGxPz8v9WkkWCZRVEEiJQa3f9qzGvHWprfX8KMO4zdRtxuX0RDJOg+sNs8/MvJm4PmWlKT8nnssZmPOXhw0oZlGlSxtK/bwTLGrw/1adE2oVImC9tOz3Bm2B+nTEKPAKRxLJ6P9kt963GtrFEKcNWuaZO5TXhBtaECCPMUIUvfnLfK+8tXPxHiTRfX0cE086RnIhZWFfjMjd2+8zhkKg1KNIog1I2izYz1uakokw7ZRhyj+0IbgsMVXi3GnXjCj+/T6BBW7sHlSRPCUkczA3fPMIjKElJHynnYTy9v9aGXPey5YgrUgSKaA/HN++Oz96R+mfNjTL0QbBcrcPRMPR33QMnuCzGpTqDBwi0Zk9DFHf3A8MI796unGdHLo3XP82sM3zzfUVVuT3oE+Sp9kTVQigRXJbK2qAk0Nw3JtoTvIQRkZ7iVzUh9JvuG9Sn09ScSBqk3GFzrZurK6gqsoku4ZuRfEOXzQNaNdS3V/kqT1lQBnlaJGm/+LJsFFictjZaDV58MSAqPJwNW5yUjP2uYOasi7GsgYejW4dIPGgNPhydK/QLPdNbM7wZKj2Dq8jT5lOGtGXz632J9PdqdZYG82LY1Z0ckgh54wZ4/3zKQUoJoodKzgmN6CdwudhHicS51D40mbIi4UxTIkI43GYOdwXVnjxfbahg0as8oieWS4XjubfCBChZkST86fuFCNgPsrmrbIZO5AIpOUOBcYChdLdd12dEeNp8AjODgNYqjX6Uop0vVOszi0PuqoNI37Q1e0YOQHPuxOvDY+Ob74LwApGodYs3M5YGVp3jufH1N1umL0K0fuGShONp21D04sdaY8jK/W1iGhK1OX/8Zt4W3UgCYFf+4da1hw2nRaSP2AyJaUyMI+TSp1Ajrt7SDVK0UKTQcNZWsWa9ldd6yT2UToRqbSAwjf2aeQtBrDopw+lU+fDYiFD+6tcHqgvHk1Gr8fZkrK3f9LdfL1iVblELhkE4z0614PZGn05pKspuJ0RSSlH2o/LyJhMWT/pj1s4fltplOSSYa+MyN9oaVDMs4gml8tZPVE1cL5JyMA5wM5a/gIv9kOL6ImBejbk2WvWOAmtrjKk3Oh8eFr5/VxkLrM15aDA0ZyhKydrdd5c2NwrOs5OSEO58/R1MU7CfupDSbzQ4jMphVJLAXA3fMN7XTr1z6SRorU5S6brBtrnaeIrtkhOHg7Asff1ajWn8YYN1yL2RCz3JhsPpbGhS0keU0hqEBjkXpaQgFaUMSsqFP329gAWDCkOBZXX2e2UchN2YnpLa198tuDu7XWEqyuO5Mc/OPK9A1wh3rTBO9IEohWT0qbGNCAkwaCGlrrQ2DyL6iTk9xoktT0jvSdRqT+M182pMQ8Kis0XVoKROmOalk6CU+hw0pKcptpTBwjYekIVrRZGz8LOvRr79ZuV2EC5rMAzKmLVn2taz7rL22BqyUnJwe8h9YGJw3jwYQ1ZUOiMc90KaEmFGzsq8JHLuSfQa/5p70SMhlPJ8qlfYUklU682Zaexn6aK06sxrzwfeOx30mQ1lrY1pE2MsotPkwtPraIncqpNSYncTrGt0GJyEcS9czl0G2+2V20PCj8HpYjjClCCXjGowjglF0SQ8noIvXmS+/9DrgYcPxrQK46YZhgepCLuSeDzWjs8fcf9ukM7b9Qn6+qyBN3uaLFPpqHRlpdfq8erlV7J3JUdPNULEj5qjm7Jr1rW8Wp31EgzaW17uwRf3I+/eV7wFGvDT95W//tsvGU8r+1EYU3fXcOd+n6AJSYQ3jw0VwaqwnI3L0ahLv8blb53f1j2kvplp6r+lJEqBPDxTbk2CygaDQcdynnsM07h9f/zzgYtlG8a0ZqzWdQnb6LemQI9/XLZOT6Clu9HanPMSrNazr0g8TYi3i/Hq//yCVITpdy9IdIHELIgQpr1Abfzmt69p3+5AetFUTVhrP5r/+n7k7s0L/s1/O6AbQTEPxkHY74WSfqgVlpJ7+20zgjXr0ycbtldjW4MnQ6gmkvb+hVmwVMebEcgTKngI+i+++SV/9Z9edrhbg5vbXtzU6rTmhMD//P2Zw83AtMv9iZHoHOHeJiRDtF7tJZEOqQHTLExrsFSo5miCm13vNf7rWLhJym35oTueZ9/y0CYhbXB3uayk1BHIIwh6Sx690t5nxDGPHwgk8tGfqWS8gUpnn94MzQXaXebn/+U1pVwTYWaeAzH4J69GRIQ/fbP0xJVgHQISXP7lWySgulBnuLnvLribO22elv40yli0D1tHQhVe/UKRv/7A/teKu1E/mhk2g9b6rJK7IZtWeZlXPAK3j6Hsh6Vx3V6H92LJNtEmJRiLPjV0rwgEoLuxawFlJ0/KlLuxvCn86n98xXqsfPlyYJoSy2KECMd//i3N4OY/v+Lx97BcepjkHKyPzuH3X9Ky8EpebtkeFOf3b+HmuwGpwbg/MJyej6pWp67O5dJJ0PVnbdtJ431M51rayl8wgkv33Nq5yVgUTelJPrPa/kxMydcbbAusfzjyOBb+rh34V1/vuR+E/Hdf8v4338JPBF+cBPzT//5TaukPVMjvDe6C6SaxvGl89b9+QlyUMvTsXc/O5fEL/tnfKwJ9tijt2Q2Z/UFZTz3R2UcaXqf4V90wunixFXFP6eGj6Pn4RAmoEagmVPtUS59g/WFlKZLIJciy8e7lLpBT0P6Q+ZsPh251gUOC/L+/pP7OMYUvSkEOUAJ8dXIU8nJCv1/Y/cPPKUWRAkmV5MEv//6rbQizx2bJypCFofShbIJNFJWnjH3FpzHpU/zmBMOYnih0tT8PAT5Sq3e7gpI4tdMTJH58+l0tcnIuwtCU27Oyf/wlrxSm/QDhmDfMYa9dOxHtRGkaFDMnHH7e7ll+e8+Q+6SpIuQCh8NAa87aWh+Xd6cUIac+QaLZSZE6+5Seya8gdnOzZ63GuixYF49J/x8zhT3zO4aTtDPBeW5P+kSnCw2VTFZVUgqG0vAklEHRTd8fhsJpK5Nrdcahd3m6IhtbbeBPvH03dU1vv1NUnf2oeJQnk1/mruKklHqNngXaD0+zDMplXsB71Xa6NEjCMjfGkjH90cnLczgICbYH/KwZQ4E89NPOh8xxGwnOmyYgCbKKME1QNG+CZice4f3f+1EIukuXHKj0ktQNSoFpVHqVKTTbRNIhM+bujuel8/kyJHZT5nheKduNWqN3paXrAR2+AtXA6RL3x9q+/Ugi/zgXTB8Jpiknhm39y/xs2GFInC+VnHqjxVpHGMSlYy8QqUOd5E4b88a6zBov7285nc6sqzOMwn6vrIt9ZHdl2LA9ApY12I+ZFpv+57AblMtayaqU/Kz1XeEr6Oun1KXyJ10/GjeHG86XSxdYSr+/uvpW8TVyzs+6YMBau2H6PjphG4syb+unBBrWE9QwCmXsp9Fqv/iLuxvG4Um74u37R+alYXun5KCuPTVfpcicO+FprXGefzgEea3nAxhLpuS0CRagOSiFp0Klbuvf3R4YyrOrH0/HLp95r/Tq2uGwk6O+LtKVoh/L582eYWMomZwTZj1nkUSeUEU18ATNhQ8fTpj3slE2hjYMwuGjTk6Xu7rF7+5unpTaK19ZDZbFcO9QdJgKN7sOk1cP+Lg3qBqEdr7+8HDGnD/D7h+HwDW53dwctvKZH3SaanWucxC7KbOfhFy25yMb7alCatW6mKhBtMZaG8vWRLw7FIYhsZ8y+6kw/Uh9KSJ8//ahn6pdXdhorW2cvSECu71y2rxjGjP2g/V9q/ljk7D6L8DNPlMGZTf1XDKN+UdtbuHdh2OvFv0Z9qzZJoIaKrDbCZfNO6YxkfHOtlIkJPWaW7bRFQ/dHonpCXJdDNcMySkqvQbfYi6VxK4/f8K1LxtmpNxr/5S6Fng+G8PQW1hmASHUZhi5P2VqIB7P+v4GZWwU1qWP9GSV58bpJpGPuq0vz+tr7jDYkzucL04p2td3OhHCt3K2/UUPo3mjrc8EJRqsm5+F9XrexDB/0nEo0mHGw/DIhAesz77ZWnteIORZ/fkL8GZh2LqN9WufP3hqNV71BBq2acweG6fQ7gWqCfPgozLiSTb7v7jkDyO9damBAAAAAElFTkSuQmCC";

  // src/preview_scenes.ts
  function setupPreviewScenes() {
    PreviewScene.menu_categories.hytale = {
      _label: "Hytale"
    };
    let base_path = "https://cdn.jsdelivr.net/gh/JannisX11/hytale-blockbench-plugin/src/references/default/";
    default_default.preview_models.forEach((model) => model.texture = default_default2);
    let scene2 = new PreviewScene("hytale_default", {
      ...default_default,
      name: "Hytale",
      category: "hytale",
      cubemap: [
        base_path + "skybox_0.webp",
        base_path + "skybox_1.webp",
        base_path + "skybox_2.webp",
        base_path + "skybox_3.webp",
        base_path + "skybox_4.webp",
        base_path + "skybox_5.webp"
      ]
    });
    track(scene2);
    track(...scene2.preview_models);
    let player_model = new PreviewModel("hytale_player", {
      ...player_default,
      name: "Hytale Player",
      texture: player_default2
    });
    track(player_model);
    function updateSizes() {
      let block_size = Format?.block_size ?? 64;
      player_model.model_3d.scale.set(block_size / 64, block_size / 64, block_size / 64);
      player_model.model_3d.position.x = -block_size;
      let model = PreviewModel.models.hytale_default;
      model.model_3d.scale.set(block_size / 16, block_size / 16, block_size / 16);
    }
    track(Blockbench.on("select_format", updateSizes));
  }

  // src/uv_canvas_resize.ts
  var CROP_CSS = `
.uv_crop_overlay {
    position: absolute;
    inset: 0;
    pointer-events: none;
    z-index: 20;
}
.uv_crop_box {
    position: absolute;
    border: 2px dashed var(--color-accent);
    box-sizing: border-box;
    pointer-events: auto;
    cursor: move;
}
.uv_crop_shade {
    position: absolute;
    background: rgba(0, 0, 0, 0.5);
    pointer-events: none;
}
.uv_crop_handle {
    position: absolute;
    width: 10px;
    height: 10px;
    background: var(--color-accent);
    border: 1px solid var(--color-light);
    box-sizing: border-box;
    pointer-events: auto;
}
.uv_crop_handle.corner { width: 12px; height: 12px; }
.uv_crop_handle.nw { top: -6px; left: -6px; cursor: nwse-resize; }
.uv_crop_handle.n { top: -5px; left: 50%; transform: translateX(-50%); cursor: ns-resize; }
.uv_crop_handle.ne { top: -6px; right: -6px; cursor: nesw-resize; }
.uv_crop_handle.e { top: 50%; right: -5px; transform: translateY(-50%); cursor: ew-resize; }
.uv_crop_handle.se { bottom: -6px; right: -6px; cursor: nwse-resize; }
.uv_crop_handle.s { bottom: -5px; left: 50%; transform: translateX(-50%); cursor: ns-resize; }
.uv_crop_handle.sw { bottom: -6px; left: -6px; cursor: nesw-resize; }
.uv_crop_handle.w { top: 50%; left: -5px; transform: translateY(-50%); cursor: ew-resize; }
.uv_crop_grid {
    position: absolute;
    inset: 0;
    pointer-events: none;
    overflow: hidden;
}
.uv_crop_grid_line {
    position: absolute;
    background: rgba(255, 255, 255, 0.2);
}
.uv_crop_grid_line.h { left: 0; right: 0; height: 1px; }
.uv_crop_grid_line.v { top: 0; bottom: 0; width: 1px; }
.uv_crop_width {
    position: absolute;
    top: -4%;
    left: 50%;
    color: var(--color-light);
    font-size: 24px;
    font-weight: 500;
    white-space: nowrap;
    pointer-events: none;
    transform-origin: center bottom;
}
.uv_crop_height {
    position: absolute;
    left: -4%;
    top: 50%;
    color: var(--color-light);
    font-size: 24px;
    font-weight: 500;
    white-space: nowrap;
    pointer-events: none;
    transform-origin: right center;
}
`;
  var UVCropTool = class {
    overlay = null;
    cropBox = null;
    uvFrame = null;
    bounds = { left: 0, top: 0, right: 64, bottom: 64 };
    dragging = null;
    dragStart = { x: 0, y: 0 };
    boundsStart = { left: 0, top: 0, right: 0, bottom: 0 };
    texture = null;
    active = false;
    unwatchers = [];
    onDeactivate = null;
    constructor(onDeactivate) {
      this.onDeactivate = onDeactivate || null;
    }
    activate() {
      const uvVue = UVEditor.vue;
      this.texture = uvVue?.texture || Texture.getDefault();
      if (!this.texture) {
        Blockbench.showQuickMessage("No texture selected", 2e3);
        return;
      }
      this.uvFrame = Panels.uv?.node?.querySelector("#uv_frame");
      if (!this.uvFrame) {
        Blockbench.showQuickMessage("UV panel not found", 2e3);
        return;
      }
      this.active = true;
      this.bounds = { left: 0, top: 0, right: this.texture.uv_width, bottom: this.texture.uv_height };
      this.createOverlay();
      this.updateDisplay();
      this.addEventListeners();
    }
    deactivate() {
      if (!this.active) return;
      this.active = false;
      this.removeOverlay();
      this.removeEventListeners();
      this.hideQuickMessage();
      this.onDeactivate?.();
    }
    createOverlay() {
      if (!this.uvFrame) return;
      this.overlay = document.createElement("div");
      this.overlay.className = "uv_crop_overlay";
      for (const pos of ["top", "right", "bottom", "left"]) {
        const shade = document.createElement("div");
        shade.className = `uv_crop_shade shade_${pos}`;
        this.overlay.appendChild(shade);
      }
      this.cropBox = document.createElement("div");
      this.cropBox.className = "uv_crop_box";
      this.cropBox.innerHTML = `
            <div class="uv_crop_grid"></div>
            <div class="uv_crop_handle corner nw" data-handle="nw"></div>
            <div class="uv_crop_handle n" data-handle="n"></div>
            <div class="uv_crop_handle corner ne" data-handle="ne"></div>
            <div class="uv_crop_handle e" data-handle="e"></div>
            <div class="uv_crop_handle corner se" data-handle="se"></div>
            <div class="uv_crop_handle s" data-handle="s"></div>
            <div class="uv_crop_handle corner sw" data-handle="sw"></div>
            <div class="uv_crop_handle w" data-handle="w"></div>
            <div class="uv_crop_width"></div>
            <div class="uv_crop_height"></div>
        `;
      this.overlay.appendChild(this.cropBox);
      this.uvFrame.appendChild(this.overlay);
      Blockbench.showQuickMessage("Enter to apply, Esc to cancel, Shift for fine control", 36e5);
    }
    hideQuickMessage() {
      const el = document.getElementById("quick_message_box");
      if (el) el.remove();
    }
    removeOverlay() {
      this.overlay?.remove();
      this.overlay = null;
      this.cropBox = null;
    }
    getScale() {
      const vue = UVEditor.vue;
      return vue?.inner_width / (this.texture?.uv_width || 64) || 1;
    }
    getInnerOffset() {
      const vue = UVEditor.vue;
      return { x: vue?.inner_left || 0, y: vue?.inner_top || 0 };
    }
    uvToScreen(uvX, uvY) {
      const scale = this.getScale();
      const offset = this.getInnerOffset();
      return { x: offset.x + uvX * scale, y: offset.y + uvY * scale };
    }
    updateDisplay() {
      if (!this.overlay || !this.cropBox || !this.uvFrame) return;
      const topLeft = this.uvToScreen(this.bounds.left, this.bounds.top);
      const bottomRight = this.uvToScreen(this.bounds.right, this.bounds.bottom);
      const left = topLeft.x, top = topLeft.y;
      const width = bottomRight.x - topLeft.x, height = bottomRight.y - topLeft.y;
      Object.assign(this.cropBox.style, {
        left: `${left}px`,
        top: `${top}px`,
        width: `${width}px`,
        height: `${height}px`
      });
      const frameWidth = this.uvFrame.clientWidth;
      const frameHeight = this.uvFrame.clientHeight;
      const shades = {
        top: { left: "0", top: "0", right: "0", height: `${Math.max(0, top)}px` },
        bottom: { left: "0", bottom: "0", right: "0", height: `${Math.max(0, frameHeight - top - height)}px` },
        left: { left: "0", top: `${Math.max(0, top)}px`, width: `${Math.max(0, left)}px`, height: `${height}px` },
        right: { right: "0", top: `${Math.max(0, top)}px`, width: `${Math.max(0, frameWidth - left - width)}px`, height: `${height}px` }
      };
      for (const [pos, styles] of Object.entries(shades)) {
        const el = this.overlay.querySelector(`.shade_${pos}`);
        if (el) Object.assign(el.style, styles);
      }
      const uvFactor = this.texture ? this.texture.width / this.texture.uv_width : 1;
      const pixelWidth = Math.round((this.bounds.right - this.bounds.left) * uvFactor);
      const pixelHeight = Math.round((this.bounds.bottom - this.bounds.top) * uvFactor);
      const widthEl = this.cropBox.querySelector(".uv_crop_width");
      if (widthEl) {
        widthEl.textContent = `${pixelWidth}px`;
        widthEl.style.fontSize = "14px";
        widthEl.style.transform = `translateX(-50%) translateY(calc(-100% - 4px))`;
      }
      const heightEl = this.cropBox.querySelector(".uv_crop_height");
      if (heightEl) {
        heightEl.textContent = `${pixelHeight}px`;
        heightEl.style.fontSize = "14px";
        heightEl.style.transform = `translateX(calc(-100% - 4px)) translateY(-50%)`;
      }
      this.updateGrid(width, height);
    }
    updateGrid(boxWidth, boxHeight) {
      if (!this.cropBox || !this.texture) return;
      const grid = this.cropBox.querySelector(".uv_crop_grid");
      if (!grid) return;
      grid.innerHTML = "";
      const uvFactor = this.texture.width / this.texture.uv_width;
      const gridStep = 32 / uvFactor;
      const scale = this.getScale();
      const cropWidth = this.bounds.right - this.bounds.left;
      const cropHeight = this.bounds.bottom - this.bounds.top;
      const firstV = Math.ceil(this.bounds.left / gridStep) * gridStep;
      for (let uv = firstV; uv < this.bounds.right; uv += gridStep) {
        if (uv <= this.bounds.left) continue;
        const pct = (uv - this.bounds.left) / cropWidth * 100;
        const line = document.createElement("div");
        line.className = "uv_crop_grid_line v";
        line.style.left = `${pct}%`;
        grid.appendChild(line);
      }
      const firstH = Math.ceil(this.bounds.top / gridStep) * gridStep;
      for (let uv = firstH; uv < this.bounds.bottom; uv += gridStep) {
        if (uv <= this.bounds.top) continue;
        const pct = (uv - this.bounds.top) / cropHeight * 100;
        const line = document.createElement("div");
        line.className = "uv_crop_grid_line h";
        line.style.top = `${pct}%`;
        grid.appendChild(line);
      }
    }
    handleMouseDown = (e) => {
      if (!this.active) return;
      if (e.button === 1) return;
      const target = e.target;
      if (target.classList.contains("uv_crop_handle")) {
        this.dragging = target.dataset.handle;
      } else if (target.classList.contains("uv_crop_box") || target.closest(".uv_crop_box")) {
        if (target.tagName === "BUTTON") return;
        this.dragging = "move";
      } else {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      this.dragStart = { x: e.clientX, y: e.clientY };
      this.boundsStart = { ...this.bounds };
      document.addEventListener("mousemove", this.handleMouseMove);
      document.addEventListener("mouseup", this.handleMouseUp);
    };
    handleMouseMove = (e) => {
      if (!this.dragging || !this.texture) return;
      const scale = this.getScale();
      const dx = (e.clientX - this.dragStart.x) / scale;
      const dy = (e.clientY - this.dragStart.y) / scale;
      const minSize = 1;
      const b = this.boundsStart;
      const handlers = {
        move: () => {
          this.bounds = { left: b.left + dx, right: b.right + dx, top: b.top + dy, bottom: b.bottom + dy };
        },
        nw: () => {
          this.bounds.left = Math.min(b.left + dx, b.right - minSize);
          this.bounds.top = Math.min(b.top + dy, b.bottom - minSize);
        },
        n: () => {
          this.bounds.top = Math.min(b.top + dy, b.bottom - minSize);
        },
        ne: () => {
          this.bounds.right = Math.max(b.right + dx, b.left + minSize);
          this.bounds.top = Math.min(b.top + dy, b.bottom - minSize);
        },
        e: () => {
          this.bounds.right = Math.max(b.right + dx, b.left + minSize);
        },
        se: () => {
          this.bounds.right = Math.max(b.right + dx, b.left + minSize);
          this.bounds.bottom = Math.max(b.bottom + dy, b.top + minSize);
        },
        s: () => {
          this.bounds.bottom = Math.max(b.bottom + dy, b.top + minSize);
        },
        sw: () => {
          this.bounds.left = Math.min(b.left + dx, b.right - minSize);
          this.bounds.bottom = Math.max(b.bottom + dy, b.top + minSize);
        },
        w: () => {
          this.bounds.left = Math.min(b.left + dx, b.right - minSize);
        }
      };
      handlers[this.dragging]();
      if (!e.shiftKey) {
        this.snapToGrid();
      }
      this.snapToEdges();
      this.updateDisplay();
    };
    // Snap bounds to 32px grid increments
    snapToGrid() {
      if (!this.texture) return;
      const uvFactor = this.texture.width / this.texture.uv_width;
      const gridStep = 32 / uvFactor;
      const snap = (val) => Math.round(val / gridStep) * gridStep;
      this.bounds.left = snap(this.bounds.left);
      this.bounds.right = snap(this.bounds.right);
      this.bounds.top = snap(this.bounds.top);
      this.bounds.bottom = snap(this.bounds.bottom);
    }
    // Magnetic snap to original canvas edges
    snapToEdges() {
      if (!this.texture) return;
      const snapThreshold = 3;
      const edges = { left: 0, top: 0, right: this.texture.uv_width, bottom: this.texture.uv_height };
      if (Math.abs(this.bounds.left - edges.left) < snapThreshold) this.bounds.left = edges.left;
      if (Math.abs(this.bounds.left - edges.right) < snapThreshold) this.bounds.left = edges.right;
      if (Math.abs(this.bounds.right - edges.left) < snapThreshold) this.bounds.right = edges.left;
      if (Math.abs(this.bounds.right - edges.right) < snapThreshold) this.bounds.right = edges.right;
      if (Math.abs(this.bounds.top - edges.top) < snapThreshold) this.bounds.top = edges.top;
      if (Math.abs(this.bounds.top - edges.bottom) < snapThreshold) this.bounds.top = edges.bottom;
      if (Math.abs(this.bounds.bottom - edges.top) < snapThreshold) this.bounds.bottom = edges.top;
      if (Math.abs(this.bounds.bottom - edges.bottom) < snapThreshold) this.bounds.bottom = edges.bottom;
    }
    handleMouseUp = () => {
      this.dragging = null;
      document.removeEventListener("mousemove", this.handleMouseMove);
      document.removeEventListener("mouseup", this.handleMouseUp);
    };
    handleKeyDown = (e) => {
      if (!this.active) return;
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        this.apply();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.deactivate();
      }
    };
    addEventListeners() {
      this.overlay?.addEventListener("mousedown", this.handleMouseDown);
      this.uvFrame?.addEventListener("wheel", () => this.updateDisplay());
      document.addEventListener("keydown", this.handleKeyDown);
      Blockbench.on("resize_window", this.updateDisplay.bind(this));
      const vue = UVEditor.vue;
      if (vue?.$watch) {
        for (const prop of ["zoom", "inner_left", "inner_top"]) {
          this.unwatchers.push(vue.$watch(prop, () => this.updateDisplay()));
        }
        this.unwatchers.push(vue.$watch("texture", () => this.deactivate()));
      }
    }
    removeEventListeners() {
      this.overlay?.removeEventListener("mousedown", this.handleMouseDown);
      document.removeEventListener("mousemove", this.handleMouseMove);
      document.removeEventListener("mouseup", this.handleMouseUp);
      document.removeEventListener("keydown", this.handleKeyDown);
      Blockbench.removeListener("resize_window", this.updateDisplay);
      this.unwatchers.forEach((fn) => fn());
      this.unwatchers = [];
    }
    // Crops textures and adjusts UVs based on context (attachment vs main model)
    apply() {
      if (!this.texture) return;
      const selectedTexture = this.texture;
      const textureGroupUuid = selectedTexture.group;
      const isAttachmentTexture = !!textureGroupUuid;
      let texturesToCrop;
      let elementsToAffect;
      if (isAttachmentTexture) {
        texturesToCrop = Texture.all.filter((t) => t.group === textureGroupUuid);
        const relatedCollections = Collection.all.filter((c) => {
          const collectionTexUuid = c.texture;
          return texturesToCrop.some((t) => t.uuid === collectionTexUuid);
        });
        elementsToAffect = Outliner.elements.filter(
          (el) => relatedCollections.some((c) => c.contains(el))
        );
      } else {
        const collectionTextureUuids = new Set(
          Collection.all.map((c) => c.texture).filter(Boolean)
        );
        texturesToCrop = Texture.all.filter(
          (t) => !t.group && !collectionTextureUuids.has(t.uuid)
        );
        elementsToAffect = Outliner.elements.filter(
          (el) => !Collection.all.some((c) => c.contains(el))
        );
      }
      if (texturesToCrop.length === 0) {
        Blockbench.showQuickMessage("No textures to crop", 2e3);
        return;
      }
      const refUvFactor = selectedTexture.width / selectedTexture.uv_width;
      const newWidth = Math.round((this.bounds.right - this.bounds.left) * refUvFactor);
      const newHeight = Math.round((this.bounds.bottom - this.bounds.top) * refUvFactor);
      if (newWidth < 1 || newHeight < 1) {
        Blockbench.showQuickMessage("Invalid crop size", 2e3);
        return;
      }
      Undo.initEdit({ textures: texturesToCrop, bitmap: true });
      for (const texture of texturesToCrop) {
        const uvFactor = texture.width / texture.uv_width;
        const pixelLeft = Math.round(this.bounds.left * uvFactor);
        const pixelTop = Math.round(this.bounds.top * uvFactor);
        const pixelWidth = Math.round((this.bounds.right - this.bounds.left) * uvFactor);
        const pixelHeight = Math.round((this.bounds.bottom - this.bounds.top) * uvFactor);
        const tempCanvas = document.createElement("canvas");
        tempCanvas.width = texture.width;
        tempCanvas.height = texture.height;
        tempCanvas.getContext("2d").drawImage(texture.img, 0, 0);
        texture.width = texture.canvas.width = pixelWidth;
        texture.height = texture.canvas.height = pixelHeight;
        const ctx = texture.ctx;
        ctx.clearRect(0, 0, pixelWidth, pixelHeight);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(tempCanvas, -pixelLeft, -pixelTop);
        texture.uv_width = pixelWidth / uvFactor;
        texture.uv_height = pixelHeight / uvFactor;
        texture.updateChangesAfterEdit();
      }
      Undo.finishEdit(isAttachmentTexture ? "Crop attachment texture" : "Crop model textures");
      const cubes = elementsToAffect.filter((el) => el instanceof Cube && !!el.faces);
      if (cubes.length && (this.bounds.left || this.bounds.top)) {
        Undo.initEdit({ elements: cubes });
        const offsetX = this.bounds.left;
        const offsetY = this.bounds.top;
        for (const cube of cubes) {
          if (cube.box_uv) {
            cube.uv_offset[0] -= offsetX;
            cube.uv_offset[1] -= offsetY;
          } else {
            for (const key in cube.faces) {
              const uv = cube.faces[key].uv;
              uv[0] -= offsetX;
              uv[1] -= offsetY;
              uv[2] -= offsetX;
              uv[3] -= offsetY;
            }
          }
        }
        Canvas.updateView({ elements: cubes, element_aspects: { uv: true } });
        Undo.finishEdit("Adjust UV after cropping");
      }
      UVEditor.vue.$forceUpdate();
      this.deactivate();
    }
  };
  var cropTool = null;
  var resizeToggle = null;
  function setupUVCanvasResize() {
    const style = Blockbench.addCSS(CROP_CSS);
    track(style);
    cropTool = new UVCropTool(() => {
      resizeToggle?.set(false);
    });
    let originalReverseSelect = UVEditor.reverseSelect;
    UVEditor.reverseSelect = function(...args) {
      if (cropTool.active) return;
      originalReverseSelect.call(UVEditor, ...args);
    };
    track({
      delete() {
        UVEditor.reverseSelect = originalReverseSelect;
      }
    });
    resizeToggle = new Toggle("hytale_resize_uv_canvas", {
      name: "Resize UV Canvas",
      icon: "crop",
      category: "uv",
      condition: { formats: FORMAT_IDS, modes: ["edit"] },
      onChange: (value) => {
        if (value) {
          cropTool?.activate();
        } else {
          cropTool?.deactivate();
        }
      }
    });
    track(resizeToggle);
    Toolbars.uv_editor?.add(resizeToggle, 1);
    track(Blockbench.on("select_mode", () => {
      cropTool?.deactivate();
      resizeToggle?.set(false);
    }));
    track({ delete: () => {
      cropTool?.deactivate();
      cropTool = null;
      resizeToggle = null;
    } });
  }

  // src/pivot_control.ts
  var pivotFollowEnabled = true;
  var dragHandoff = null;
  function commitPivotFollow() {
    dragHandoff?.commit();
  }
  function resumePivotFollow() {
    dragHandoff?.resume();
  }
  function setupPivotControl() {
    StateMemory.init("hytale_pivot_follow", "boolean");
    pivotFollowEnabled = StateMemory.get("hytale_pivot_follow") ?? true;
    let toggle = new Toggle("hytale_pivot_follow", {
      name: "Pivot Follow",
      description: "When enabled, the pivot point moves along with the element when using the move tool",
      icon: pivotFollowEnabled ? "location_searching" : "location_disabled",
      category: "edit",
      condition: { formats: FORMAT_IDS, modes: ["edit"], tools: ["move_tool"] },
      default: pivotFollowEnabled,
      onChange(value) {
        pivotFollowEnabled = value;
        StateMemory.set("hytale_pivot_follow", value);
        toggle.setIcon(value ? "location_searching" : "location_disabled");
      }
    });
    let tsItem = BarItems.transform_space;
    if (tsItem) {
      for (let toolbar of Object.values(Toolbars)) {
        let children = toolbar.children;
        if (Array.isArray(children) && children.includes(tsItem)) {
          let index = children.indexOf(tsItem);
          toolbar.add(toggle, index + 1);
          break;
        }
      }
    }
    let snapshots = null;
    let trackedCubeUuid = null;
    let savedUpdatePivotMarker = null;
    function onPointerDown() {
      if (!Transformer?.axis) return;
      startTracking();
    }
    function startTracking() {
      if (!isHytaleFormat() || !Modes.edit) return;
      if (Toolbox.selected?.id !== "move_tool") return;
      if (Group.selected.length) return;
      snapshots = /* @__PURE__ */ new Map();
      for (let el2 of Outliner.selected) {
        if (el2 instanceof Cube) {
          snapshots.set(el2.uuid, {
            initialOrigin: [...el2.origin],
            initialFrom: [...el2.from]
          });
        }
      }
      if (snapshots.size === 0) {
        snapshots = null;
        return;
      }
      trackedCubeUuid = null;
      for (let [uuid] of snapshots) {
        let el2 = OutlinerNode.uuids[uuid];
        if (el2 instanceof Cube && el2.mesh?.parent) {
          trackedCubeUuid = uuid;
          break;
        }
      }
      if (!trackedCubeUuid) return;
      let el = OutlinerNode.uuids[trackedCubeUuid];
      if (!savedUpdatePivotMarker) savedUpdatePivotMarker = Canvas.updatePivotMarker;
      Canvas.updatePivotMarker = () => true;
      if (!pivotFollowEnabled) {
        let worldPos = new THREE.Vector3();
        let worldQuat = new THREE.Quaternion();
        el.mesh.getWorldPosition(worldPos);
        Canvas.pivot_marker.getWorldQuaternion(worldQuat);
        Canvas.scene.add(Canvas.pivot_marker);
        Canvas.pivot_marker.position.copy(worldPos);
        Canvas.pivot_marker.quaternion.copy(worldQuat);
      }
    }
    function onPointerMove() {
      if (!pivotFollowEnabled || !snapshots || !trackedCubeUuid) return;
      let snap = snapshots.get(trackedCubeUuid);
      let el = OutlinerNode.uuids[trackedCubeUuid];
      if (!snap || !(el instanceof Cube) || !el.mesh) return;
      let originMoved = el.origin[0] !== snap.initialOrigin[0] || el.origin[1] !== snap.initialOrigin[1] || el.origin[2] !== snap.initialOrigin[2];
      if (!originMoved) {
        Canvas.pivot_marker.position.set(
          el.from[0] - snap.initialFrom[0],
          el.from[1] - snap.initialFrom[1],
          el.from[2] - snap.initialFrom[2]
        );
      } else {
        Canvas.pivot_marker.position.set(0, 0, 0);
      }
    }
    function onFinishEdit() {
      applyAndStopTracking();
    }
    function applyAndStopTracking() {
      if (!snapshots) return;
      let snapshotsCopy = snapshots;
      snapshots = null;
      trackedCubeUuid = null;
      if (savedUpdatePivotMarker) {
        Canvas.updatePivotMarker = savedUpdatePivotMarker;
        savedUpdatePivotMarker = null;
      }
      let modified = [];
      for (let [uuid, snap] of snapshotsCopy) {
        let el = OutlinerNode.uuids[uuid];
        if (!(el instanceof Cube) || !el.mesh) continue;
        let originMoved = el.origin[0] !== snap.initialOrigin[0] || el.origin[1] !== snap.initialOrigin[1] || el.origin[2] !== snap.initialOrigin[2];
        if (pivotFollowEnabled && !originMoved) {
          let delta = new THREE.Vector3(
            el.from[0] - snap.initialFrom[0],
            el.from[1] - snap.initialFrom[1],
            el.from[2] - snap.initialFrom[2]
          );
          delta.applyQuaternion(el.mesh.quaternion);
          let desired = [
            snap.initialOrigin[0] + delta.x,
            snap.initialOrigin[1] + delta.y,
            snap.initialOrigin[2] + delta.z
          ];
          el.transferOrigin(desired, false);
          modified.push(el);
        } else if (!pivotFollowEnabled && originMoved) {
          el.transferOrigin(snap.initialOrigin, false);
          modified.push(el);
        }
      }
      Canvas.pivot_marker.position.set(0, 0, 0);
      Canvas.pivot_marker.quaternion.identity();
      Canvas.updatePivotMarker();
      if (modified.length > 0) {
        Canvas.updateView({
          elements: modified,
          element_aspects: { transform: true, geometry: true }
        });
      }
    }
    function onPointerUp() {
      if (!snapshots) return;
      let pendingSnapshots = snapshots;
      setTimeout(() => {
        if (snapshots !== pendingSnapshots) return;
        if (Undo.current_save) return;
        snapshots = null;
        trackedCubeUuid = null;
        if (savedUpdatePivotMarker) {
          Canvas.updatePivotMarker = savedUpdatePivotMarker;
          savedUpdatePivotMarker = null;
        }
        Canvas.pivot_marker.position.set(0, 0, 0);
        Canvas.pivot_marker.quaternion.identity();
        Canvas.updatePivotMarker();
      }, 0);
    }
    Blockbench.on("finish_edit", onFinishEdit);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointermove", onPointerMove, false);
    document.addEventListener("pointerup", onPointerUp, true);
    dragHandoff = { commit: applyAndStopTracking, resume: startTracking };
    let toolOptions = {
      move_tool: "Move",
      resize_tool: "Resize",
      rotate_tool: "Rotate",
      pivot_tool: "Pivot",
      vertex_snap_tool: "Vertex Snap"
    };
    let dblClickToolA = new Setting("hytale_dblclick_tool_a", {
      name: "Double Click Tool A",
      description: 'First tool in the double-click toggle pair. Requires "Double Click Switch Tools" to be enabled in Blockbench controls settings.',
      category: "controls",
      type: "select",
      value: "move_tool",
      options: toolOptions
    });
    track(dblClickToolA);
    let dblClickToolB = new Setting("hytale_dblclick_tool_b", {
      name: "Double Click Tool B",
      description: 'Second tool in the double-click toggle pair. Requires "Double Click Switch Tools" to be enabled in Blockbench controls settings.',
      category: "controls",
      type: "select",
      value: "resize_tool",
      options: toolOptions
    });
    track(dblClickToolB);
    let originalToggleTransforms = Toolbox.toggleTransforms;
    Toolbox.toggleTransforms = function() {
      let a = dblClickToolA.value;
      let b = dblClickToolB.value;
      if (Toolbox.selected.id === a && BarItems[b] instanceof Tool) {
        BarItems[b]?.select();
      } else if (Toolbox.selected.id === b && BarItems[a] instanceof Tool) {
        BarItems[a]?.select();
      }
    };
    function centerBones(axis) {
      let bones = Group.multi_selected.filter((group) => !Group.multi_selected.some((other) => group.isChildOf(other, 128)));
      let groups = [];
      let elements = [];
      for (let bone of bones) {
        bone.forEachChild((child) => {
          groups.push(child);
        }, Group, true);
        bone.forEachChild((child) => {
          elements.push(child);
        }, OutlinerElement);
      }
      Undo.initEdit({ elements, groups, outliner: true });
      for (let bone of bones) {
        let difference = new THREE.Vector3();
        difference.setComponent(axis, -bone.mesh.getWorldPosition(new THREE.Vector3()).getComponent(axis));
        difference.applyQuaternion(bone.mesh.parent.getWorldQuaternion(new THREE.Quaternion()).invert());
        bone.forEachChild((child) => {
          child.origin.V3_add(difference);
        }, Group, true);
        bone.forEachChild((cube) => {
          cube.origin.V3_add(difference);
          cube.from.V3_add(difference);
          cube.to.V3_add(difference);
        }, Cube);
      }
      Canvas.updateAllBones(groups);
      Canvas.updateView({
        elements,
        element_aspects: { transform: true, geometry: true },
        selection: true
      });
      Undo.finishEdit(`Center selection on ${"XYZ"[axis]} axis`);
    }
    let centerActions = [BarItems.center_x, BarItems.center_y, BarItems.center_z];
    let originalCenterClicks = centerActions.map((action) => action.click);
    centerActions.forEach((action, axis) => {
      action.click = function(...args) {
        if (!isHytaleFormat() || !Modes.edit || !Group.first_selected) return originalCenterClicks[axis].apply(this, args);
        centerBones(axis);
      };
    });
    track(toggle, {
      delete() {
        Blockbench.removeListener("finish_edit", onFinishEdit);
        document.removeEventListener("pointerdown", onPointerDown, true);
        document.removeEventListener("pointermove", onPointerMove, false);
        document.removeEventListener("pointerup", onPointerUp, true);
        dragHandoff = null;
        if (savedUpdatePivotMarker) {
          Canvas.updatePivotMarker = savedUpdatePivotMarker;
          savedUpdatePivotMarker = null;
        }
        Toolbox.toggleTransforms = originalToggleTransforms;
        centerActions.forEach((action, axis) => {
          action.click = originalCenterClicks[axis];
        });
      }
    });
  }

  // src/alt_duplicate.ts
  function setupAltDuplicate() {
    const keybindItem = new KeybindItem("hytale_duplicate_drag_modifier", {
      name: "Duplicate While Dragging",
      description: "Hold this key while dragging the gizmo to duplicate",
      keybind: new Keybind({ key: 18 }),
      category: "edit"
    });
    track(keybindItem);
    let isDragging = false;
    let modifierWasPressed = false;
    let isCombinedUndoActive = false;
    let combinedUndoCubesBefore = 0;
    let combinedUndoGroups = [];
    let combinedUndoOriginals = { elements: [], groups: [] };
    let originalInitEdit = null;
    let originalFinishEdit = null;
    function isModifierPressed(event) {
      const kb = keybindItem.keybind;
      if (kb.key === 18 || kb.alt) return event.altKey || Pressing.overrides.alt;
      if (kb.key === 17 || kb.ctrl) return event.ctrlKey || Pressing.overrides.ctrl;
      if (kb.key === 16 || kb.shift) return event.shiftKey || Pressing.overrides.shift;
      if (kb.key === 91 || kb.ctrl) return event.metaKey || Pressing.overrides.ctrl;
    }
    function isModifierKey(event) {
      const kb = keybindItem.keybind;
      return event.keyCode === kb.key || event.key === "Alt" && (kb.key === 18 || kb.alt) || event.key === "Control" && (kb.key === 17 || kb.ctrl) || event.key === "Shift" && (kb.key === 16 || kb.shift);
    }
    function duplicateGroups() {
      const allNewGroups = [];
      const oldSelectedGroups = Group.multi_selected.slice();
      Group.multi_selected.empty();
      for (const group of oldSelectedGroups) {
        group.selected = false;
        const newGroup = group.duplicate();
        newGroup.forEachChild((g) => allNewGroups.push(g), Group, true);
        newGroup.multiSelect();
        allNewGroups.push(newGroup);
      }
      return allNewGroups;
    }
    function duplicateElements() {
      Outliner.selected.slice().forEach((obj, i) => {
        if (obj.parent instanceof OutlinerElement && obj.parent.selected) return;
        Outliner.selected[i] = obj.duplicate();
      });
    }
    function performDuplicationForCombinedUndo() {
      const hasGroups = Group.all.some((g) => g.selected);
      const hasElements = Outliner.selected.length > 0;
      if (!hasGroups && !hasElements) return false;
      combinedUndoCubesBefore = Outliner.elements.length;
      combinedUndoGroups = [];
      originalInitEdit = Undo.initEdit.bind(Undo);
      originalFinishEdit = Undo.finishEdit.bind(Undo);
      const openAspects = Undo.current_save?.aspects;
      combinedUndoOriginals = {
        elements: openAspects?.elements?.slice() ?? [],
        groups: openAspects?.groups?.slice() ?? []
      };
      if (!openAspects) {
        originalInitEdit({ outliner: true, elements: [], groups: [], selection: true });
      }
      Undo.initEdit = () => {
      };
      Undo.finishEdit = () => {
      };
      if (hasGroups) {
        combinedUndoGroups = duplicateGroups();
      } else {
        duplicateElements();
      }
      updateSelection();
      isCombinedUndoActive = true;
      return true;
    }
    function finishCombinedUndo() {
      if (!isCombinedUndoActive) return;
      isCombinedUndoActive = false;
      if (originalInitEdit) Undo.initEdit = originalInitEdit;
      if (originalFinishEdit) Undo.finishEdit = originalFinishEdit;
      originalInitEdit = null;
      originalFinishEdit = null;
      Undo.finishEdit("Duplicate and move", {
        outliner: true,
        elements: [...combinedUndoOriginals.elements, ...Outliner.elements.slice(combinedUndoCubesBefore)],
        groups: [...combinedUndoOriginals.groups, ...combinedUndoGroups],
        selection: true
      });
      combinedUndoOriginals = { elements: [], groups: [] };
    }
    function onMouseDown(event) {
      if (isCombinedUndoActive) return;
      const axis = Transformer?.axis;
      const hasSelection = Outliner.selected.length > 0 || Group.all.some((g) => g.selected);
      const isTransformTool = Toolbox.selected?.id === "move_tool" || Toolbox.selected?.id === "rotate_tool";
      if (!axis || !hasSelection || !isTransformTool || !Modes.edit) return;
      if (isModifierPressed(event)) {
        event.stopImmediatePropagation();
        if (!performDuplicationForCombinedUndo()) return;
        isDragging = true;
        modifierWasPressed = true;
        setTimeout(() => {
          event.target?.dispatchEvent(new PointerEvent("pointerdown", {
            bubbles: true,
            cancelable: true,
            clientX: event.clientX,
            clientY: event.clientY,
            button: event.button,
            buttons: event.buttons,
            view: window,
            pointerId: 1,
            pointerType: "mouse"
          }));
        }, 0);
      } else {
        isDragging = true;
        modifierWasPressed = false;
      }
    }
    function onKeyDown(event) {
      if (!isDragging || !isModifierKey(event) || modifierWasPressed) return;
      const isTransformTool = Toolbox.selected?.id === "move_tool" || Toolbox.selected?.id === "rotate_tool";
      if (!isTransformTool || !Modes.edit) return;
      modifierWasPressed = true;
      commitPivotFollow();
      if (isCombinedUndoActive) finishCombinedUndo();
      performDuplicationForCombinedUndo();
      resumePivotFollow();
    }
    function onKeyUp(event) {
      if (isModifierKey(event)) modifierWasPressed = false;
    }
    function onMouseUp() {
      isDragging = false;
      modifierWasPressed = false;
      if (isCombinedUndoActive) setTimeout(finishCombinedUndo, 0);
    }
    const events = [
      ["pointerdown", onMouseDown],
      ["pointerup", onMouseUp],
      ["mouseup", onMouseUp],
      ["keydown", onKeyDown],
      ["keyup", onKeyUp]
    ];
    events.forEach(([type, handler]) => document.addEventListener(type, handler, true));
    track({ delete: () => events.forEach(([type, handler]) => document.removeEventListener(type, handler, true)) });
  }

  // src/mirror_fix.ts
  function hasDescendantElements(group) {
    for (let child of group.children) {
      if (child instanceof OutlinerElement) return true;
      if (child instanceof Group && hasDescendantElements(child)) return true;
    }
    return false;
  }
  function findOrCreateMirrorParent(child, center) {
    let parent = child.parent;
    if (!(parent instanceof Group)) return "root";
    if (Math.epsilon(parent.origin[0], center) && MirrorModeling.isParentTreeSymmetrical(child, { center })) {
      return parent;
    }
    let mirrorGrandparent = findOrCreateMirrorParent(parent, center);
    let mirrorOriginX = MirrorModeling.flipCoord(parent.origin[0]);
    let mirrorRotY = -parent.rotation[1];
    let mirrorRotZ = -parent.rotation[2];
    let searchList = mirrorGrandparent instanceof Group ? mirrorGrandparent.children : Outliner.root;
    let match = searchList.find((node) => {
      if (!(node instanceof Group)) return false;
      if (!node.origin.equals) return false;
      return Math.epsilon(node.origin[0], mirrorOriginX) && Math.epsilon(node.origin[1], parent.origin[1]) && Math.epsilon(node.origin[2], parent.origin[2]) && Math.epsilon(node.rotation[1], mirrorRotY) && Math.epsilon(node.rotation[2], mirrorRotZ);
    });
    if (match) return match;
    let mirror = new Group(parent);
    flipGroupName(mirror);
    mirror.origin[0] = mirrorOriginX;
    mirror.rotation[1] = mirrorRotY;
    mirror.rotation[2] = mirrorRotZ;
    mirror.isOpen = parent.isOpen;
    mirror.addTo(mirrorGrandparent).init();
    mirror.createUniqueName();
    return mirror;
  }
  function flipGroupName(node) {
    const pairs = {
      right: "left",
      Right: "Left",
      RIGHT: "LEFT",
      R: "L",
      r: "l"
    };
    for (let [a, b] of Object.entries(pairs)) {
      if (tryReplaceName(node, a, b)) return;
      if (tryReplaceName(node, b, a)) return;
    }
  }
  function tryReplaceName(node, from, to) {
    if (!node.name.includes(from)) return false;
    let regex = from;
    if (from.length === 1) {
      regex = new RegExp(`(?<=^|[_. -])${from}(?=[_. -]|$)`);
    }
    let result = node.name.replace(regex, to);
    if (result === node.name) return false;
    node.name = result;
    return true;
  }
  function mirrorGroupTree(source, targetParent, center) {
    let mirrorOriginX = MirrorModeling.flipCoord(source.origin[0]);
    let searchList = targetParent instanceof Group ? targetParent.children : Outliner.root;
    let exists = searchList.some(
      (node) => node instanceof Group && Math.epsilon(node.origin[0], mirrorOriginX) && Math.epsilon(node.origin[1], source.origin[1]) && Math.epsilon(node.origin[2], source.origin[2])
    );
    if (exists) return;
    let mirror = new Group(source);
    flipGroupName(mirror);
    mirror.origin[0] = mirrorOriginX;
    mirror.rotation[1] *= -1;
    mirror.rotation[2] *= -1;
    mirror.isOpen = source.isOpen;
    mirror.addTo(targetParent).init();
    mirror.createUniqueName();
    for (let child of source.children) {
      if (child instanceof Group) {
        mirrorGroupTree(child, mirror, center);
      }
    }
  }
  function setupMirrorFix() {
    let action = BarItems.apply_mirror_modeling;
    let origClick = action.click;
    action.click = function(...args) {
      if (!isHytaleFormat()) return origClick.apply(this, args);
      let center = Format.centered_grid ? 0 : 8;
      let toggle = BarItems.mirror_modeling;
      let valueBefore = toggle.value;
      toggle.value = true;
      let selectedGroups = Group.all.filter((g) => g.selected);
      let emptyGroups = selectedGroups.filter((g) => !hasDescendantElements(g));
      Undo.initEdit({
        elements: Outliner.selected,
        groups: Group.selected,
        outliner: true
      });
      let groupsBefore = new Set(Group.all);
      for (let group of emptyGroups) {
        let isCentered = Math.epsilon(group.origin[0], center) && MirrorModeling.isParentTreeSymmetrical(group, { center });
        if (isCentered) continue;
        let mirrorParent = findOrCreateMirrorParent(group, center);
        mirrorGroupTree(group, mirrorParent, center);
      }
      Undo.finishEdit("Applied mirror modeling", {
        elements: Outliner.selected,
        groups: [...Group.selected, ...Group.all.filter((g) => !groupsBefore.has(g))],
        outliner: true
      });
      toggle.value = valueBefore;
    };
    track({
      delete() {
        action.click = origClick;
      }
    });
  }

  // src/change_orientation.ts
  function canChangeParentGroup(cube) {
    let parent = cube.parent;
    if (parent instanceof Group == false || !parent.selected) return false;
    if (parent.children.find((c) => c instanceof Cube == false || !c.selected)) return false;
    return true;
  }
  function changeCubeOrientation(axis, direction) {
    let affected_groups = [];
    let changed_groups = [];
    for (let cube of Cube.selected) {
      if (canChangeParentGroup(cube)) affected_groups.safePush(cube.parent);
    }
    Undo.initEdit({ elements: Cube.selected, groups: affected_groups });
    for (let cube of Cube.selected) {
      let flip_direction = direction == -1;
      if (axis == 1) flip_direction = !flip_direction;
      let node_to_rotate = canChangeParentGroup(cube) ? cube.parent : cube;
      let quat_initial = Reusable.quat2.copy(node_to_rotate.mesh.quaternion);
      cube.roll(axis, flip_direction ? 3 : 1, node_to_rotate.origin);
      if (changed_groups.includes(node_to_rotate)) {
        continue;
      } else if (node_to_rotate instanceof Group) {
        changed_groups.push(node_to_rotate);
      }
      let change_euler = Reusable.euler1.set(0, 0, 0);
      change_euler[getAxisLetter(axis)] = Math.degToRad(-direction * 90);
      node_to_rotate.mesh.quaternion.multiplyQuaternions(quat_initial, Reusable.quat1.setFromEuler(change_euler));
      let new_rotation = node_to_rotate.mesh.rotation.toArray().slice(0, 3).map((r) => Math.radToDeg(r));
      node_to_rotate.rotation.V3_set(new_rotation.map((r) => Math.roundTo(r, 2)));
      node_to_rotate.preview_controller.updateTransform(node_to_rotate);
    }
    ;
    Undo.finishEdit("Change cube orientation");
    updateSelection();
  }
  function setupChangeOrientation() {
    let action = new Action("change_cube_orientation", {
      name: "Change Orientation",
      icon: "screen_rotation_up",
      condition: { modes: ["edit"], selected: { cube: true } },
      children: [
        {
          id: "x_plus",
          name: "X+",
          icon: "rotate_right",
          color: "x",
          click() {
            changeCubeOrientation(0, 1);
          }
        },
        {
          id: "x_minus",
          name: "X-",
          icon: "rotate_left",
          color: "x",
          click() {
            changeCubeOrientation(0, -1);
          }
        },
        {
          id: "y_plus",
          name: "Y+",
          icon: "rotate_right",
          color: "y",
          click() {
            changeCubeOrientation(1, 1);
          }
        },
        {
          id: "y_minus",
          name: "Y-",
          icon: "rotate_left",
          color: "y",
          click() {
            changeCubeOrientation(1, -1);
          }
        },
        {
          id: "z_plus",
          name: "Z+",
          icon: "rotate_right",
          color: "z",
          click() {
            changeCubeOrientation(2, 1);
          }
        },
        {
          id: "z_minus",
          name: "Z-",
          icon: "rotate_left",
          color: "z",
          click() {
            changeCubeOrientation(2, -1);
          }
        }
      ],
      click(e) {
        new Menu("change_cube_orientation", this.children, {}).open(e.target);
      }
    });
    for (let item of action.children) {
      action.addSubKeybind(item.id, item.name, null, item.click);
    }
    MenuBar.menus.transform.addAction(action);
    track(action);
  }

  // src/group_rotation.ts
  function isTransformNode(node) {
    return node instanceof Group || node instanceof OutlinerElement && "origin" in node;
  }
  var rotationAffectsChildren = true;
  function setupGroupRotation() {
    let toggle = new Toggle("hytale_rotation_affects_children", {
      name: "Rotation Affects Children",
      description: "When enabled, children follow the rotation of the parent group. When disabled, only the group rotates while children stay in place.",
      icon: "link",
      category: "edit",
      condition: {
        formats: FORMAT_IDS,
        modes: ["edit"],
        method: () => {
          let group = Group.first_selected;
          return !!(group && group.children.length > 0);
        }
      },
      default: true,
      onChange(value) {
        rotationAffectsChildren = value;
        toggle.setIcon(value ? "link" : "link_off");
      }
    });
    let rsItem = BarItems.rotation_space;
    if (rsItem) {
      for (let toolbar of Object.values(Toolbars)) {
        let index = toolbar.children.indexOf(rsItem);
        if (index !== -1) {
          toolbar.add(toggle, index + 1);
          break;
        }
      }
    }
    Toolbars.element_rotation?.add(toggle);
    let rotateSnapshots = null;
    let cumulativeAngle = 0;
    function getTopSelectedGroups() {
      return Group.multi_selected.filter((g) => !(g.parent instanceof Group && g.parent.selected));
    }
    function canCounterRotate() {
      if (!isHytaleFormat() || Modes.id !== "edit" || !Format.bone_rig || rotationAffectsChildren) return false;
      let group = Group.first_selected;
      return !!(group && group.children.length > 0);
    }
    function quatFromRotation(rotation) {
      return new THREE.Quaternion().setFromEuler(new THREE.Euler(
        Math.degToRad(rotation[0]),
        Math.degToRad(rotation[1]),
        Math.degToRad(rotation[2]),
        "ZYX"
      ));
    }
    function applyCounterRotation(groups, axisNumber, totalAngle) {
      let elementsToUpdate = [];
      let axis = new THREE.Vector3();
      axis.setComponent(axisNumber, 1);
      let delta = new THREE.Quaternion().setFromAxisAngle(axis, Math.degToRad(totalAngle));
      for (let group of groups) {
        let snap = rotateSnapshots?.get(group.uuid);
        if (!snap) continue;
        let newQuat;
        if (snap.spaceMode === "local") {
          newQuat = snap.initialQuat.clone().multiply(delta);
        } else if (snap.spaceMode === "global") {
          let p = snap.parentWorldQuat;
          let localDelta = new THREE.Quaternion().multiplyQuaternions(p.clone().invert(), delta).multiply(p);
          newQuat = new THREE.Quaternion().multiplyQuaternions(localDelta, snap.initialQuat);
        } else {
          newQuat = new THREE.Quaternion().multiplyQuaternions(delta, snap.initialQuat);
        }
        let e = new THREE.Euler().setFromQuaternion(newQuat, "ZYX");
        group.rotation[0] = Math.radToDeg(e.x);
        group.rotation[1] = Math.radToDeg(e.y);
        group.rotation[2] = Math.radToDeg(e.z);
        counterRotateChildren(group, snap, elementsToUpdate);
      }
      return elementsToUpdate;
    }
    function counterRotateChildren(group, snap, elementsToUpdate) {
      let dQ = quatFromRotation(group.rotation).invert().multiply(snap.initialQuat);
      let groupOrigin = new THREE.Vector3(...group.origin);
      for (let child of group.children.filter(isTransformNode)) {
        let cs = snap.children.get(child.uuid);
        if (!cs) continue;
        let offset = new THREE.Vector3(...cs.origin).sub(groupOrigin).applyQuaternion(dQ);
        let newOrigin = groupOrigin.clone().add(offset);
        child.origin[0] = newOrigin.x;
        child.origin[1] = newOrigin.y;
        child.origin[2] = newOrigin.z;
        if (cs.rotation) {
          let cq = quatFromRotation(cs.rotation).premultiply(dQ);
          let ce = new THREE.Euler().setFromQuaternion(cq, "ZYX");
          child.rotation[0] = Math.radToDeg(ce.x);
          child.rotation[1] = Math.radToDeg(ce.y);
          child.rotation[2] = Math.radToDeg(ce.z);
        }
        let od = [newOrigin.x - cs.origin[0], newOrigin.y - cs.origin[1], newOrigin.z - cs.origin[2]];
        if (child instanceof Cube && cs.from && cs.to) {
          for (let i = 0; i < 3; i++) {
            child.from[i] = cs.from[i] + od[i];
            child.to[i] = cs.to[i] + od[i];
          }
        }
        if (child instanceof Group) {
          child.forEachChild((desc) => {
            let ds = snap.descendants.get(desc.uuid);
            if (!ds || !isTransformNode(desc)) return;
            for (let i = 0; i < 3; i++) desc.origin[i] = ds.origin[i] + od[i];
            if (desc instanceof Cube && ds.from && ds.to) {
              for (let i = 0; i < 3; i++) {
                desc.from[i] = ds.from[i] + od[i];
                desc.to[i] = ds.to[i] + od[i];
              }
            }
          });
        }
        if (child instanceof OutlinerElement) elementsToUpdate.push(child);
        if (child instanceof Group) {
          child.forEachChild((el) => {
            if (el instanceof OutlinerElement) elementsToUpdate.push(el);
          }, OutlinerElement);
        }
      }
    }
    function refreshView(elements) {
      Canvas.updateAllBones();
      Canvas.updateView({
        elements,
        element_aspects: { geometry: true, transform: true }
      });
    }
    function snapshotAndInitEdit(groups, spaceMode) {
      rotateSnapshots = /* @__PURE__ */ new Map();
      let elements = [];
      let allGroups = [...groups];
      for (let group of groups) {
        let childSnaps = /* @__PURE__ */ new Map();
        let descendantSnaps = /* @__PURE__ */ new Map();
        for (let child of group.children.filter(isTransformNode)) {
          childSnaps.set(child.uuid, {
            origin: [...child.origin],
            rotation: child.rotation ? [...child.rotation] : void 0,
            from: child instanceof Cube ? [...child.from] : void 0,
            to: child instanceof Cube ? [...child.to] : void 0
          });
          if (child instanceof OutlinerElement) elements.push(child);
          if (child instanceof Group) {
            allGroups.push(child);
            child.forEachChild((el) => {
              if (!isTransformNode(el)) return;
              if (el instanceof OutlinerElement) elements.push(el);
              if (el instanceof Group) allGroups.push(el);
              descendantSnaps.set(el.uuid, {
                origin: [...el.origin],
                from: el instanceof Cube ? [...el.from] : void 0,
                to: el instanceof Cube ? [...el.to] : void 0
              });
            });
          }
        }
        let parentWorldQuat = new THREE.Quaternion();
        if (group.parent instanceof Group && group.parent.mesh) {
          parentWorldQuat.setFromRotationMatrix(
            new THREE.Matrix4().extractRotation(group.parent.mesh.matrixWorld)
          );
        }
        rotateSnapshots.set(group.uuid, {
          initialQuat: quatFromRotation(group.rotation),
          parentWorldQuat,
          spaceMode,
          children: childSnaps,
          descendants: descendantSnaps
        });
      }
      Undo.initEdit({ elements, groups: allGroups });
    }
    let module = new TransformerModule("hytale_group_rotate", {
      priority: 2,
      condition: () => Toolbox.selected?.id === "rotate_tool" && canCounterRotate(),
      updateGizmo() {
        if (!Transformer.visible) return;
        let group = Group.first_selected;
        if (!group || !group.mesh) {
          Transformer.detach();
          return;
        }
        Transformer.rotation_object = group;
        group.mesh.getWorldPosition(Transformer.position);
        Transformer.position.sub(Canvas.scene.position);
        let space = getEditTransformSpace();
        if (typeof space === "number" && space >= 2) {
          Transformer.rotation_ref = group.mesh;
        } else if (space instanceof OutlinerNode && isTransformNode(space) && space.getTypeBehavior("parent")) {
          Transformer.rotation_ref = space.mesh;
        } else {
          Transformer.rotation_ref = null;
        }
      },
      calculateOffset(context) {
        let snap = getRotationInterval(context.event);
        let angle = context.angle ?? 0;
        angle = Math.round(angle / snap) * snap;
        if (Math.abs(angle) > 300) angle = angle > 0 ? -snap : snap;
        return angle;
      },
      onStart() {
        cumulativeAngle = 0;
        let groups = getTopSelectedGroups();
        let space = getEditTransformSpace();
        let spaceMode;
        if (typeof space === "number" && space >= 2) spaceMode = "local";
        else if (space instanceof OutlinerNode) spaceMode = "bone";
        else spaceMode = "global";
        snapshotAndInitEdit(groups, spaceMode);
      },
      onMove(context) {
        let { axis_number, value } = context;
        let difference = value - (this.previous_value ?? value);
        if (difference > 180) difference -= 360;
        if (difference < -180) difference += 360;
        cumulativeAngle += difference;
        let groups = getTopSelectedGroups();
        let elementsToUpdate = applyCounterRotation(groups, axis_number, cumulativeAngle);
        Blockbench.setCursorTooltip(trimFloatNumber(cumulativeAngle));
        refreshView(elementsToUpdate);
        updateSelection();
      },
      onEnd(context) {
        rotateSnapshots = null;
        if (context.has_changed && context.keep_changes) {
          Undo.finishEdit("Rotate group");
        }
        updateSelection();
      },
      onCancel() {
        rotateSnapshots = null;
        Undo.cancelEdit(true);
      }
    });
    let sliders = ["slider_rotation_x", "slider_rotation_y", "slider_rotation_z"].map((id) => BarItems[id]);
    let originals = sliders.map(({ onBefore, change, onAfter }) => ({ onBefore, change, onAfter }));
    sliders.forEach((slider, i) => {
      let original = originals[i];
      slider.onBefore = function() {
        if (!canCounterRotate()) return original.onBefore?.call(this);
        snapshotAndInitEdit(getTopSelectedGroups(), "local");
      };
      slider.change = function(modify) {
        original.change.call(this, modify);
        if (!rotateSnapshots) return;
        let elementsToUpdate = [];
        for (let group of getTopSelectedGroups()) {
          let snap = rotateSnapshots.get(group.uuid);
          if (snap) counterRotateChildren(group, snap, elementsToUpdate);
        }
        refreshView(elementsToUpdate);
      };
      slider.onAfter = function(difference) {
        original.onAfter?.call(this, difference);
        rotateSnapshots = null;
      };
    });
    track(toggle, {
      delete() {
        module.delete();
        sliders.forEach((slider, i) => Object.assign(slider, originals[i]));
      }
    });
  }

  // src/rotation_gizmo.ts
  var ARC_STEP = 5;
  var ARC_MAX_SEGMENTS = 360 / ARC_STEP;
  var TICK_MIN_INTERVAL = 5;
  var TICK_RADIUS = [1.06, 1.16];
  var FILL_OPACITY = 0.25;
  var RENDER_ORDER = 1e3;
  function setupRotationGizmo() {
    let rotateGizmo = Transformer.children.find((child) => {
      return "handleGizmos" in child && "XYZE" in child.handleGizmos;
    });
    if (!rotateGizmo) return;
    function overlayMaterial(material) {
      material.depthTest = false;
      material.depthWrite = false;
      material.transparent = true;
      return material;
    }
    function circlePoints(radius, segments) {
      let points = [];
      for (let i = 0; i < segments; i++) {
        let a = i / segments * Math.PI * 2;
        points.push(Math.cos(a) * radius, Math.sin(a) * radius, 0);
      }
      return points;
    }
    let lineMaterial = overlayMaterial(new THREE.LineBasicMaterial());
    let fillMaterial = overlayMaterial(new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, opacity: FILL_OPACITY }));
    let ringGeometry = new THREE.BufferGeometry();
    ringGeometry.setAttribute("position", new THREE.Float32BufferAttribute(circlePoints(1, 64), 3));
    let ring = new THREE.LineLoop(ringGeometry, lineMaterial);
    let arcGeometry = new THREE.BufferGeometry();
    arcGeometry.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array((ARC_MAX_SEGMENTS + 2) * 3), 3));
    let arcIndex = [];
    for (let i = 1; i <= ARC_MAX_SEGMENTS; i++) arcIndex.push(0, i, i + 1);
    arcGeometry.setIndex(arcIndex);
    let arc = new THREE.Mesh(arcGeometry, fillMaterial);
    let diskGeometry = new THREE.BufferGeometry();
    diskGeometry.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, ...circlePoints(1, 64)], 3));
    let diskIndex = [];
    for (let i = 1; i <= 64; i++) diskIndex.push(0, i, i % 64 + 1);
    diskGeometry.setIndex(diskIndex);
    let disk = new THREE.Mesh(diskGeometry, fillMaterial);
    let spokesGeometry = new THREE.BufferGeometry();
    spokesGeometry.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0], 3));
    let spokes = new THREE.LineSegments(spokesGeometry, lineMaterial);
    let ticksGeometry = new THREE.BufferGeometry();
    let tickMaterial = overlayMaterial(new THREE.LineBasicMaterial({ color: 16777215 }));
    let ticks = new THREE.LineSegments(ticksGeometry, tickMaterial);
    let tickInterval = 0;
    let overlay = new THREE.Object3D();
    overlay.add(disk, arc, ring, spokes, ticks);
    overlay.children.forEach((child) => child.renderOrder = RENDER_ORDER);
    overlay.visible = false;
    rotateGizmo.add(overlay);
    let drag = null;
    function isActive() {
      return isHytaleFormat() && Modes.edit && Toolbox.selected.transformerMode === "rotate";
    }
    function setTicks(interval) {
      if (interval === tickInterval) return;
      tickInterval = interval;
      let points = [];
      for (let a = 0; a < 360 - 1e-6; a += interval) {
        let cos = Math.cos(Math.degToRad(a)), sin = Math.sin(Math.degToRad(a));
        points.push(cos * TICK_RADIUS[0], sin * TICK_RADIUS[0], 0, cos * TICK_RADIUS[1], sin * TICK_RADIUS[1], 0);
      }
      ticksGeometry.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
    }
    function setArc(angle) {
      let turns = Math.floor(Math.abs(angle) / 360);
      let remainder = Math.sign(angle) * (Math.abs(angle) % 360);
      let segments = Math.max(1, Math.ceil(Math.abs(remainder) / ARC_STEP));
      let positions = arcGeometry.getAttribute("position");
      positions.setXYZ(0, 0, 0, 0);
      for (let i = 0; i <= segments; i++) {
        let a = Math.degToRad(remainder * i / segments);
        positions.setXYZ(i + 1, Math.cos(a), Math.sin(a), 0);
      }
      positions.needsUpdate = true;
      arcGeometry.setDrawRange(0, segments * 3);
      disk.visible = turns > 0;
      let spokePositions = spokesGeometry.getAttribute("position");
      spokePositions.setXYZ(3, Math.cos(Math.degToRad(angle)), Math.sin(Math.degToRad(angle)), 0);
      spokePositions.needsUpdate = true;
    }
    function getBasis(axis, frozenQuat, startAngle) {
      let a = Math.degToRad(startAngle);
      let start, normal;
      if (axis === "E") {
        let planeQuat = frozenQuat.clone().multiply(rotateGizmo.activePlane.quaternion);
        start = new THREE.Vector3(Math.cos(a), Math.sin(a), 0).applyQuaternion(planeQuat);
        normal = new THREE.Vector3(0, 0, 1).applyQuaternion(planeQuat);
      } else {
        start = {
          X: new THREE.Vector3(0, Math.cos(a), Math.sin(a)),
          Y: new THREE.Vector3(Math.sin(a), 0, Math.cos(a)),
          Z: new THREE.Vector3(Math.cos(a), Math.sin(a), 0)
        }[axis].applyQuaternion(frozenQuat);
        normal = new THREE.Vector3().setComponent("XYZ".indexOf(axis), 1).applyQuaternion(frozenQuat);
      }
      let side = normal.clone().cross(start);
      return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(start, side, normal));
    }
    function show(axis) {
      lineMaterial.color.copy(axis === "E" ? gizmo_colors.outline : gizmo_colors["rgb"[["X", "Y", "Z"].indexOf(axis)]]);
      fillMaterial.color.copy(lineMaterial.color);
      overlay.scale.setScalar(axis === "E" ? 1.2 : 1);
      overlay.visible = true;
      rotateGizmo.handles.visible = false;
    }
    function hide() {
      drag = null;
      overlay.visible = false;
      rotateGizmo.handles.visible = true;
    }
    let proto = TransformerModule.prototype;
    let original = {
      dispatchPointerDown: proto.dispatchPointerDown,
      dispatchMove: proto.dispatchMove,
      dispatchEnd: proto.dispatchEnd,
      dispatchCancel: proto.dispatchCancel
    };
    proto.dispatchPointerDown = function(context) {
      original.dispatchPointerDown.call(this, context);
      hide();
      let axis = Transformer.axis;
      if (!isActive() || !["X", "Y", "Z", "E"].includes(axis)) return;
      let frozenQuat = new THREE.Quaternion();
      if (Transformer.rotation_ref) {
        frozenQuat.setFromRotationMatrix(new THREE.Matrix4().extractRotation(Transformer.rotation_ref.matrixWorld));
      }
      drag = { axis, frozenQuat, basisQuat: null, lastValue: null, total: 0 };
    };
    proto.dispatchMove = function(context) {
      original.dispatchMove.call(this, context);
      if (!drag || this.previous_value == null || context.angle == null) return;
      if (!drag.basisQuat) {
        drag.basisQuat = getBasis(drag.axis, drag.frozenQuat, context.angle);
        drag.lastValue = this.initial_value;
        show(drag.axis);
      }
      let difference = this.previous_value - drag.lastValue;
      if (difference > 180) difference -= 360;
      if (difference < -180) difference += 360;
      drag.total += difference;
      drag.lastValue = this.previous_value;
      rotateGizmo.getWorldQuaternion(overlay.quaternion).invert().multiply(drag.basisQuat);
      setArc(drag.total);
      let interval = getRotationInterval(context.event);
      ticks.visible = interval >= TICK_MIN_INTERVAL;
      if (ticks.visible) setTicks(interval);
    };
    proto.dispatchEnd = function(context) {
      original.dispatchEnd.call(this, context);
      hide();
    };
    proto.dispatchCancel = function(context) {
      original.dispatchCancel.call(this, context);
      hide();
    };
    track({
      delete() {
        hide();
        Object.assign(proto, original);
        rotateGizmo.remove(overlay);
        [ringGeometry, arcGeometry, diskGeometry, spokesGeometry, ticksGeometry].forEach((g) => g.dispose());
        [lineMaterial, fillMaterial, tickMaterial].forEach((m) => m.dispose());
      }
    });
  }

  // src/pivot_gizmo.ts
  var DOT_RADIUS = 0.07;
  var ARM_LENGTH = 0.8;
  var TIPS = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };
  function setupPivotGizmo() {
    const translateGizmo = Transformer.children.find((child) => {
      let handleGizmos = child.handleGizmos;
      return handleGizmos && Object.keys(handleGizmos).sort().join() === "X,Y,Z";
    });
    if (!translateGizmo) return;
    let dotGeometry = new THREE.SphereGeometry(DOT_RADIUS, 16, 12);
    let handles = [];
    for (let axis of ["X", "Y", "Z"]) {
      let arrow = translateGizmo.handleGizmos[axis][0][0];
      let line = translateGizmo.handleGizmos[axis][1]?.[0];
      if (!(arrow instanceof THREE.Mesh) || !line) continue;
      let dot = new THREE.Mesh(dotGeometry, arrow.material);
      dot.name = axis;
      dot.position.set(...TIPS[axis]).multiplyScalar(ARM_LENGTH);
      dot.renderOrder = arrow.renderOrder;
      dot.visible = false;
      translateGizmo.handles.add(dot);
      handles.push({ arrow, line, dot });
    }
    function update() {
      let pivot = isHytaleFormat() && Toolbox.selected?.id === "pivot_tool";
      for (let { arrow, line, dot } of handles) {
        arrow.visible = !pivot;
        dot.visible = pivot;
        line.scale.setScalar(pivot ? ARM_LENGTH : 1);
      }
    }
    let listeners = [
      ...Tool.all.map((tool) => tool.on("select", update)),
      Blockbench.on("update_selection", update),
      Blockbench.on("select_mode", update),
      Blockbench.on("select_project", update)
    ];
    update();
    track(...listeners, {
      delete() {
        for (let { arrow, line, dot } of handles) {
          translateGizmo.handles.remove(dot);
          arrow.visible = true;
          line.scale.setScalar(1);
        }
        dotGeometry.dispose();
      }
    });
  }

  // src/shortcuts.ts
  function setupShortcuts() {
    const brush_tool = BarItems.brush_tool;
    let last_brush_preset = Painter.default_brush_presets[0];
    let selecting = false;
    brush_tool.addSubKeybind("switch_preset", "Switch Preset", null, (event) => {
      if (Toolbox.selected == brush_tool && !selecting) {
        let options = [...Painter.default_brush_presets, ...StateMemory.brush_presets];
        let index = options.indexOf(last_brush_preset);
        let next_index = (index + 1) % options.length;
        let next_option = options[next_index];
        Painter.loadBrushPreset(next_option);
        Blockbench.showQuickMessage(`Brush ${next_index + 1}: ${tl(next_option.name)}`);
      }
    });
    let select_listener = brush_tool.on("select", () => {
      selecting = true;
      setTimeout(() => selecting = false, 60);
    });
    let originalApplyBrushPreset = Painter.loadBrushPreset;
    Painter.loadBrushPreset = function(preset) {
      last_brush_preset = preset;
      originalApplyBrushPreset.call(Painter, preset);
    };
    track({
      delete() {
        select_listener.delete();
        delete brush_tool.sub_keybinds.switch_preset;
        Painter.loadBrushPreset = originalApplyBrushPreset;
      }
    });
    let last_preview_id;
    let last_preview_rotation_y;
    let is_navigating_timer = 0;
    let action = new Action("snap_view_to_side_view", {
      icon: "recenter",
      name: "Snap View to Side View",
      category: "navigate",
      keybind: new Keybind({ key: 18, alt: null, shift: null, ctrl: null }),
      condition: () => Preview.selected instanceof Preview,
      click(event) {
        if (is_navigating_timer == 0 && event.keyCode <= 18) return;
        let preview = Preview.selected;
        preview.setProjectionMode(true, true);
        let center = preview.controls.target;
        let delta = preview.camera.position.clone().sub(center);
        let distance = delta.length();
        preview.camera.position.copy(center);
        if (Math.abs(delta.x) > Math.abs(delta.y) && Math.abs(delta.x) > Math.abs(delta.z)) {
          preview.camera.position.x += distance * Math.sign(delta.x);
        } else if (Math.abs(delta.y) > Math.abs(delta.z)) {
          preview.camera.position.y += distance * Math.sign(delta.y);
        } else {
          preview.camera.position.z += distance * Math.sign(delta.z);
        }
        preview.controls.stopMovement();
        setTimeout(() => {
          last_preview_id = preview.id;
          last_preview_rotation_y = preview.camera.rotation.y;
        }, 100);
      }
    });
    let on_rotate = Blockbench.on("update_camera_position", ({ preview }) => {
      is_navigating_timer = 2;
      if (preview.id == last_preview_id && preview.camera.rotation.y != last_preview_rotation_y && preview.isOrtho) {
        preview.setProjectionMode(false, true);
        last_preview_id = void 0;
        last_preview_rotation_y = void 0;
      }
    });
    document.addEventListener("pointerup", () => {
      is_navigating_timer = 0;
    }, { passive: true });
    let interval = setInterval(() => {
      if (is_navigating_timer > 0) is_navigating_timer--;
    }, 250);
    trackTimeout(interval);
    track(action, on_rotate);
    let uv_navigation_shortcut = new KeybindItem("uv_editor_navigation", {
      // @ts-expect-error
      condition: { modes: ["edit", "paint"] },
      category: "navigate",
      name: "UV Editor Navigation",
      description: "Hold this key to navigate the UV editor"
    });
    track(uv_navigation_shortcut);
    function startUVNavigate(event) {
      if (event.repeat) return;
      if (!uv_navigation_shortcut.keybind.isTriggered(event)) return;
      let target = document.elementFromPoint(mouse_pos.x, mouse_pos.y);
      if (!target || !Panels.uv.node.contains(target)) return;
      UVEditor.total_zoom_offset = [6, 6];
      let uv_navigation_start = structuredClone(mouse_pos);
      let { viewport } = UVEditor.vue.$refs;
      let margin = UVEditor.vue.getFrameMargin();
      let margin_center = [UVEditor.vue.width / 2, UVEditor.vue.height / 2];
      let original = [
        viewport.scrollLeft - 5,
        viewport.scrollTop - 5
      ];
      function movePointer(e2) {
        let x = original[0] + uv_navigation_start.x - e2.clientX + UVEditor.total_zoom_offset[0];
        let y = original[1] + uv_navigation_start.y - e2.clientY + UVEditor.total_zoom_offset[1];
        viewport.scrollLeft = Math.snapToValues(x, [margin[0], margin_center[0]], 10);
        viewport.scrollTop = Math.snapToValues(y, [margin[1], margin_center[1]], 10);
        UVEditor.vue.centered_view = (viewport.scrollLeft == margin[0] || viewport.scrollLeft == margin_center[0]) && (viewport.scrollTop == margin[1] || viewport.scrollTop == margin_center[1]);
        UVEditor.updateUVNavigator();
      }
      function movePointerStop(e) {
        removeEventListeners(document, "pointermove", movePointer);
        removeEventListeners(document, "keyup", movePointerStop);
      }
      addEventListeners(document, "pointermove", movePointer);
      addEventListeners(document, "keyup", movePointerStop);
    }
    document.addEventListener("keydown", startUVNavigate);
    track({ delete() {
      document.removeEventListener("keydown", startUVNavigate);
    } });
    let setting_used = /* @__PURE__ */ new Set();
    let toggle_pen_pressure = new Toggle("toggle_pen_pressure", {
      icon: "touch_long",
      category: "paint",
      condition: { modes: ["paint"] },
      name: "Toggle Pen Pressure",
      description: "Enable or disable Pen Pressure sensitivity",
      onChange() {
        if (!toggle_pen_pressure.value) {
          console.log("none");
          setting_used.clear();
          if (settings.brush_opacity_modifier.value == "pressure") {
            settings.brush_opacity_modifier.set("none");
            setting_used.add("opacity");
          }
          if (settings.brush_size_modifier.value == "pressure") {
            settings.brush_size_modifier.set("none");
            setting_used.add("size");
          }
        } else {
          if (setting_used.has("opacity")) {
            settings.brush_opacity_modifier.set("pressure");
          }
          if (setting_used.has("size") || !setting_used.has("opacity")) {
            settings.brush_size_modifier.set("pressure");
          }
        }
      }
    });
    let value = settings.brush_opacity_modifier.value == "pressure" || settings.brush_size_modifier.value == "pressure";
    toggle_pen_pressure.set(value);
    track(toggle_pen_pressure);
  }

  // src/pivot_snap.ts
  var CORNER_COUNT = 8;
  var CUBE_EDGES = [
    [0, 1],
    [0, 5],
    [1, 4],
    [4, 5],
    // Top face
    [2, 3],
    [2, 7],
    [3, 6],
    [6, 7],
    // Bottom face
    [0, 2],
    [1, 3],
    [4, 6],
    [5, 7]
    // Vertical
  ];
  var CUBE_FACES = [
    [0, 1, 2, 3],
    // East  (x = to)
    [4, 5, 6, 7],
    // West  (x = from)
    [0, 1, 4, 5],
    // Up    (y = to)
    [2, 3, 6, 7],
    // Down  (y = from)
    [0, 2, 5, 7],
    // South (z = to)
    [1, 3, 4, 6]
    // North (z = from)
  ];
  var COLLAPSE_PAIRS = [
    [[0, 5], [1, 4], [2, 7], [3, 6]],
    // X
    [[0, 2], [1, 3], [4, 6], [5, 7]],
    // Y
    [[0, 1], [2, 3], [4, 5], [6, 7]]
    // Z
  ];
  function getSnapTo() {
    return BarItems.snap_to?.value ?? "vertex";
  }
  function getCornerMergeMap(element) {
    let hasCollapse = false;
    let map = /* @__PURE__ */ new Map();
    for (let i = 0; i < CORNER_COUNT; i++) map.set(i, i);
    for (let dim = 0; dim < 3; dim++) {
      if (element.from[dim] !== element.to[dim]) continue;
      hasCollapse = true;
      for (let [a, b] of COLLAPSE_PAIRS[dim]) {
        let ca = map.get(a), cb = map.get(b);
        let keep = Math.min(ca, cb), drop = Math.max(ca, cb);
        if (keep === drop) continue;
        for (let [k, v] of map) {
          if (v === drop) map.set(k, keep);
        }
      }
    }
    return hasCollapse ? map : null;
  }
  function midpoint(a, b) {
    return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  }
  function buildSnapPoints(corners, mode, mergeMap) {
    if (!mergeMap) {
      if (mode === "vertex") return corners.slice();
      if (mode === "edge") return CUBE_EDGES.map(([a, b]) => midpoint(corners[a], corners[b]));
      return CUBE_FACES.map((face) => {
        let x = 0, y = 0, z = 0;
        for (let i of face) {
          x += corners[i][0];
          y += corners[i][1];
          z += corners[i][2];
        }
        return [x / face.length, y / face.length, z / face.length];
      });
    }
    let canonicals = [...new Set(mergeMap.values())].sort((a, b) => a - b);
    if (mode === "vertex") return canonicals.map((i) => corners[i]);
    if (mode === "edge") {
      let seen2 = /* @__PURE__ */ new Set();
      let points2 = [];
      for (let [ai, bi] of CUBE_EDGES) {
        let ca = mergeMap.get(ai), cb = mergeMap.get(bi);
        if (ca === cb) continue;
        let key = Math.min(ca, cb) + "," + Math.max(ca, cb);
        if (seen2.has(key)) continue;
        seen2.add(key);
        points2.push(midpoint(corners[ca], corners[cb]));
      }
      return points2;
    }
    let seen = /* @__PURE__ */ new Set();
    let points = [];
    for (let face of CUBE_FACES) {
      let unique = [...new Set(face.map((i) => mergeMap.get(i)))].sort((a, b) => a - b);
      if (unique.length < 3) continue;
      let key = unique.join(",");
      if (seen.has(key)) continue;
      seen.add(key);
      let x = 0, y = 0, z = 0;
      for (let i of unique) {
        x += corners[i][0];
        y += corners[i][1];
        z += corners[i][2];
      }
      points.push([x / unique.length, y / unique.length, z / unique.length]);
    }
    return points;
  }
  var _accentColor = null;
  var _sourceElement = null;
  function getAccentColor() {
    if (!_accentColor) {
      let css = getComputedStyle(document.body).getPropertyValue("--color-accent").trim();
      _accentColor = new THREE.Color(css || "#3e90ff");
    }
    return _accentColor;
  }
  function invalidateAccentColor() {
    _accentColor = null;
  }
  function rebuildPointsGeometry(pts, verts) {
    let positions = [];
    let colors = [];
    let { r, g, b } = gizmo_colors.grid;
    for (let v of verts) {
      positions.push(v[0], v[1], v[2]);
      colors.push(r, g, b);
    }
    pts.vertices = verts;
    pts.geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(positions), 3));
    pts.geometry.setAttribute("color", new THREE.Float32BufferAttribute(new Float32Array(colors), 3));
  }
  function recolorElementPoints(el, hoveredIndex) {
    let points = el.mesh?.vertex_points;
    if (!points) return;
    let colorAttr = points.geometry.attributes.color;
    if (!colorAttr) return;
    let arr = colorAttr.array;
    let sourceIdx = !Vertexsnap.step1 && el === _sourceElement ? Vertexsnap.vertex_index : -1;
    let count = points.geometry.attributes.position.count;
    for (let i = 0; i < count; i++) {
      let color;
      if (i === hoveredIndex) {
        color = gizmo_colors.outline;
      } else if (i === sourceIdx) {
        color = getAccentColor();
      } else {
        color = gizmo_colors.grid;
      }
      let offset = i * 3;
      arr[offset] = color.r;
      arr[offset + 1] = color.g;
      arr[offset + 2] = color.b;
    }
    colorAttr.needsUpdate = true;
  }
  var _mouse = new THREE.Vector2();
  var _raycaster = new THREE.Raycaster();
  var _camDir = new THREE.Vector3();
  var _plane = new THREE.Plane();
  var _target = new THREE.Vector3();
  function projectMouseToPlane(event, refPoint) {
    let preview = Preview.selected;
    if (!preview) return null;
    let canvasOffset = $(preview.canvas).offset();
    if (!canvasOffset) return null;
    _mouse.set(
      (event.clientX - canvasOffset.left) / preview.width * 2 - 1,
      -((event.clientY - canvasOffset.top) / preview.height) * 2 + 1
    );
    _raycaster.setFromCamera(_mouse, preview.camera);
    preview.camera.getWorldDirection(_camDir);
    _plane.setFromNormalAndCoplanarPoint(_camDir, refPoint);
    return _raycaster.ray.intersectPlane(_plane, _target) ? _target.clone() : null;
  }
  function setupPivotSnap() {
    let previewEl;
    let _prevHoveredEl = null;
    let guideLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: getAccentColor(), depthTest: false, transparent: true })
    );
    guideLine.renderOrder = 901;
    guideLine.frustumCulled = false;
    let sourceMarker = new THREE.Points(
      new THREE.BufferGeometry(),
      new THREE.PointsMaterial({
        size: 7,
        sizeAttenuation: false,
        color: getAccentColor(),
        depthTest: false,
        transparent: true
      })
    );
    sourceMarker.renderOrder = 901;
    sourceMarker.frustumCulled = false;
    function updateAccentColors() {
      invalidateAccentColor();
      let color = getAccentColor();
      guideLine.material.color.copy(color);
      sourceMarker.material.color.copy(color);
    }
    function showSourceMarker(pos) {
      sourceMarker.geometry.setAttribute("position", new THREE.BufferAttribute(
        new Float32Array(pos.toArray()),
        3
      ));
      Project.model_3d.add(sourceMarker);
      sourceMarker.position.copy(scene.position).multiplyScalar(-1);
    }
    function removeSourceMarker() {
      Project.model_3d?.remove(sourceMarker);
    }
    function removeGuideLine() {
      Project.model_3d?.remove(guideLine);
    }
    function resetSnapVisuals() {
      removeGuideLine();
      removeSourceMarker();
      _parentPivotGroup = null;
      _sourceElement = null;
    }
    function drawGuideLine(start, end) {
      guideLine.geometry.setAttribute("position", new THREE.BufferAttribute(
        new Float32Array([...start.toArray(), ...end.toArray()]),
        3
      ));
      Project.model_3d.add(guideLine);
      guideLine.position.copy(scene.position).multiplyScalar(-1);
    }
    function getPreviewEl() {
      if (!previewEl) previewEl = $("#preview").get(0);
      return previewEl;
    }
    function addHoverListener() {
      let el = getPreviewEl();
      if (el) {
        el.removeEventListener("mousemove", Vertexsnap.hoverCanvas);
        el.addEventListener("mousemove", Vertexsnap.hoverCanvas);
      }
    }
    function enterStep2(pos) {
      showSourceMarker(pos);
      addHoverListener();
      $("#preview").css("cursor", "alias");
      Blockbench.setStatusBarText();
    }
    function enterStep1() {
      resetSnapVisuals();
      Vertexsnap.step1 = true;
      $("#preview").css("cursor", "copy");
      Blockbench.setStatusBarText();
    }
    let originalAddVertices = Vertexsnap.addVertices;
    Vertexsnap.addVertices = function(element) {
      originalAddVertices.call(this, element);
      let { mesh } = element;
      if (!mesh?.vertex_points) return;
      if (!(element instanceof Cube)) return;
      let pts = mesh.vertex_points;
      let verts = pts.vertices;
      if (verts.length < CORNER_COUNT + 1) return;
      let corners = verts.slice(0, CORNER_COUNT);
      pts._snap_corners = corners;
      let mergeMap = getCornerMergeMap(element);
      let snapPoints = buildSnapPoints(corners, getSnapTo(), mergeMap);
      let allPoints = [...snapPoints, [0, 0, 0]];
      pts._parent_pivot_index = null;
      let parentGroup = element.parent;
      if (parentGroup instanceof Group && parentGroup.mesh) {
        let groupWorldPos = new THREE.Vector3();
        parentGroup.mesh.getWorldPosition(groupWorldPos);
        let localPos = mesh.worldToLocal(groupWorldPos.clone());
        pts._parent_pivot_index = allPoints.length;
        allPoints.push(localPos.toArray());
      }
      rebuildPointsGeometry(pts, allPoints);
      pts.renderOrder = 901;
      pts.material.depthTest = false;
      if (!Vertexsnap.step1 && element === _sourceElement) {
        let idx = Vertexsnap.vertex_index;
        let colorAttr = pts.geometry.attributes.color;
        if (idx >= 0 && idx < allPoints.length && colorAttr) {
          let accent = getAccentColor();
          let offset = idx * 3;
          colorAttr.array[offset] = accent.r;
          colorAttr.array[offset + 1] = accent.g;
          colorAttr.array[offset + 2] = accent.b;
          colorAttr.needsUpdate = true;
        }
      }
    };
    let originalClearVertexGizmos = Vertexsnap.clearVertexGizmos;
    Vertexsnap.clearVertexGizmos = function() {
      removeGuideLine();
      _prevHoveredEl = null;
      originalClearVertexGizmos.call(this);
      if (!Vertexsnap.step1) {
        addHoverListener();
      }
    };
    let originalCanvasClick = Vertexsnap.canvasClick;
    let _parentPivotGroup = null;
    Vertexsnap.canvasClick = function(data) {
      if (data?.type === "vertex" && Vertexsnap.step1) {
        let pts = data.element?.mesh?.vertex_points;
        if (pts?._parent_pivot_index != null && data.vertex_index === pts._parent_pivot_index) {
          let parentGroup = data.element.parent;
          if (parentGroup instanceof Group) {
            Vertexsnap.step1 = false;
            Vertexsnap.vertex_pos = Vertexsnap.getGlobalVertexPos(data.element, data.vertex);
            Vertexsnap.vertex_index = data.vertex_index;
            _sourceElement = data.element;
            _parentPivotGroup = parentGroup;
            Vertexsnap.clearVertexGizmos();
            enterStep2(Vertexsnap.vertex_pos);
            return;
          }
        }
      }
      if (!Vertexsnap.step1 && _parentPivotGroup) {
        if (!data) return;
        if (data.type !== "vertex" && !["locator", "null_object"].includes(data.element?.type)) return;
        let group = _parentPivotGroup;
        let allGroups = [group];
        group.forEachChild((child) => {
          allGroups.push(child);
        }, Group);
        let elements = [];
        group.forEachChild((child) => {
          elements.push(child);
        }, OutlinerElement);
        Undo.initEdit({ elements, groups: allGroups, outliner: true });
        let vec = Vertexsnap.getGlobalVertexPos(data.element, data.vertex);
        if (Format.bone_rig && group.parent instanceof Group && group.mesh.parent) {
          group.mesh.parent.worldToLocal(vec);
        }
        let vec_array = vec.toArray();
        if (group.parent instanceof Group) {
          vec_array.V3_add(group.parent.origin);
        }
        group.transferOrigin(vec_array);
        Canvas.updateAllBones(allGroups);
        Canvas.updateView({
          elements,
          element_aspects: { transform: true, geometry: true },
          selection: true
        });
        Undo.finishEdit("Use vertex snap");
        enterStep1();
        return;
      }
      let wasStep1 = Vertexsnap.step1;
      originalCanvasClick.call(this, data);
      if (wasStep1 && !Vertexsnap.step1) {
        _sourceElement = data?.element;
        showSourceMarker(Vertexsnap.vertex_pos);
        addHoverListener();
      } else if (!wasStep1 && Vertexsnap.step1) {
        resetSnapVisuals();
      }
    };
    let originalHoverCanvas = Vertexsnap.hoverCanvas;
    Vertexsnap.hoverCanvas = function(event) {
      let data = Canvas.raycast(event);
      if (Vertexsnap.hovering) {
        Project.model_3d.remove(Vertexsnap.line);
        removeGuideLine();
        if (_prevHoveredEl) {
          recolorElementPoints(_prevHoveredEl, -1);
          _prevHoveredEl = null;
        }
      }
      let hoveredEl = data?.element;
      if (hoveredEl?.mesh?.vertex_points) {
        if (data.type === "vertex") {
          recolorElementPoints(hoveredEl, data.vertex_index);
        }
        _prevHoveredEl = hoveredEl;
      }
      if (!Vertexsnap.step1 && Vertexsnap.vertex_pos) {
        let endPos = null;
        if (data && data.type === "vertex") {
          endPos = Vertexsnap.getGlobalVertexPos(data.element, data.vertex);
          let diff = new THREE.Vector3().copy(Vertexsnap.vertex_pos).sub(endPos);
          Blockbench.setStatusBarText(tl("status_bar.vertex_distance", [trimFloatNumber(diff.length())]));
        } else {
          endPos = projectMouseToPlane(event, Vertexsnap.vertex_pos);
        }
        if (endPos) {
          drawGuideLine(Vertexsnap.vertex_pos, endPos);
        }
        Vertexsnap.hovering = true;
        return;
      }
      if (!data || data.type !== "vertex") {
        Blockbench.setStatusBarText();
        return;
      }
      Vertexsnap.hovering = true;
    };
    function cancelSnap() {
      if (Vertexsnap.step1) return;
      Vertexsnap.hovering = false;
      enterStep1();
      Vertexsnap.select();
    }
    function onKeyDown(event) {
      if (event.key === "Escape" && !Vertexsnap.step1 && Toolbox.selected?.id === "vertex_snap_tool") {
        event.stopPropagation();
        cancelSnap();
      }
    }
    document.addEventListener("keydown", onKeyDown, true);
    let snapTo = new BarSelect("snap_to", {
      name: "Vertex Snap To",
      options: {
        vertex: { name: "Vertex", icon: "fiber_manual_record" },
        edge: { name: "Edge", icon: "pen_size_3" },
        face: { name: "Face", icon: "far.fa-square" }
      },
      icon_mode: true,
      condition: () => Toolbox.selected?.id === "vertex_snap_tool",
      onChange() {
        Vertexsnap.clearVertexGizmos();
        Vertexsnap.select();
      }
    });
    track(snapTo);
    let toolbar = Toolbars.vertex_snap;
    if (toolbar) {
      let origChildren = toolbar.default_children.slice();
      toolbar.default_children = [...origChildren.slice(0, 1), "snap_to", ...origChildren.slice(1)];
      toolbar.build({ children: toolbar.default_children });
      track({
        delete() {
          toolbar.default_children = origChildren;
          toolbar.build({ children: origChildren });
        }
      });
    }
    Blockbench.on("update_selection", updateAccentColors);
    track({
      delete() {
        Vertexsnap.addVertices = originalAddVertices;
        Vertexsnap.canvasClick = originalCanvasClick;
        Vertexsnap.hoverCanvas = originalHoverCanvas;
        Vertexsnap.clearVertexGizmos = originalClearVertexGizmos;
        document.removeEventListener("keydown", onKeyDown, true);
        Blockbench.removeListener("update_selection", updateAccentColors);
        resetSnapVisuals();
        invalidateAccentColor();
        guideLine.geometry.dispose();
        guideLine.material.dispose();
        sourceMarker.geometry.dispose();
        sourceMarker.material.dispose();
      }
    });
  }

  // src/uv_group_rotation.ts
  function normalizeDegrees(degrees) {
    return (Math.round(degrees / 90) * 90 % 360 + 360) % 360;
  }
  function captureUVGroupRotation(elements = UVEditor.getMappableElements()) {
    if (!isHytaleFormat()) return null;
    let shown = UVEditor.texture;
    let faces = [];
    let min = [Infinity, Infinity], max = [-Infinity, -Infinity];
    for (let el of elements) {
      if (!(el instanceof Cube)) return null;
      if (el.box_uv) continue;
      for (let fkey of UVEditor.getSelectedFaces(el)) {
        let face = el.faces[fkey];
        if (!face || face.texture === null) continue;
        if (shown && face.getTexture() !== shown) continue;
        let rect = face.getBoundingRect();
        faces.push({
          face,
          uv: [face.uv[0], face.uv[1], face.uv[2], face.uv[3]],
          rotation: face.rotation || 0,
          center: [rect.ax + rect.w / 2, rect.ay + rect.h / 2]
        });
        min = [Math.min(min[0], rect.ax), Math.min(min[1], rect.ay)];
        max = [Math.max(max[0], rect.bx), Math.max(max[1], rect.by)];
      }
    }
    if (!faces.length) return null;
    let grid = shown ? UVEditor.getUVWidth() / shown.width : 1;
    return {
      faces,
      center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2],
      size: [max[0] - min[0], max[1] - min[1]],
      grid: grid || 1
    };
  }
  function getUVGroupFaceKeys(group) {
    return new Set(group.faces.map(({ face }) => `${face.cube.uuid}:${face.direction}`));
  }
  function applyUVGroupRotation(group, degrees) {
    let delta = normalizeDegrees(degrees);
    let quarterTurns = delta / 90;
    for (let { face, uv, rotation } of group.faces) {
      face.uv.splice(0, 4, ...uv);
      face.rotation = normalizeDegrees(rotation + delta);
      if (quarterTurns % 2 === 1) turnFace(face);
    }
    if (group.faces.length > 1) {
      let [cx, cy] = group.center;
      let [w, h] = group.size;
      let shift = 0;
      let odd = Math.round((w + h) / group.grid) % 2 === 1;
      if (odd && quarterTurns % 2 === 1) {
        shift = (h > w ? 0.5 : -0.5) * group.grid;
      }
      for (let { face, center } of group.faces) {
        let dx = center[0] - cx, dy = center[1] - cy;
        for (let i = 0; i < quarterTurns; i++) [dx, dy] = [dy, -dx];
        let rect = face.getBoundingRect();
        moveFace(face, cx + dx + shift - (rect.ax + rect.w / 2), cy + dy + shift - (rect.ay + rect.h / 2));
      }
    }
    if (UVEditor.isUVClamped()) {
      let min = [Infinity, Infinity], max = [-Infinity, -Infinity];
      for (let { face } of group.faces) {
        let rect = face.getBoundingRect();
        min = [Math.min(min[0], rect.ax), Math.min(min[1], rect.ay)];
        max = [Math.max(max[0], rect.bx), Math.max(max[1], rect.by)];
      }
      let ox = Math.max(0, -min[0]) - Math.max(0, max[0] - UVEditor.getUVWidth());
      let oy = Math.max(0, -min[1]) - Math.max(0, max[1] - UVEditor.getUVHeight());
      if (ox || oy) group.faces.forEach(({ face }) => moveFace(face, ox, oy));
    }
    let cubes = new Set(group.faces.map(({ face }) => face.cube));
    for (let cube of cubes) {
      cube.autouv = 0;
      cube.preview_controller.updateUV(cube);
    }
    function turnFace(face) {
      let [w, h] = [face.uv[2] - face.uv[0], face.uv[3] - face.uv[1]];
      face.uv[2] = face.uv[0] + h;
      face.uv[3] = face.uv[1] + w;
      if (w < 0) {
        face.uv[0] += w;
        face.uv[2] += w;
        face.uv[1] -= w;
        face.uv[3] -= w;
      }
      if (h < 0) {
        face.uv[1] += h;
        face.uv[3] += h;
        face.uv[0] -= h;
        face.uv[2] -= h;
      }
    }
    function moveFace(face, x, y) {
      face.uv[0] += x;
      face.uv[2] += x;
      face.uv[1] += y;
      face.uv[3] += y;
    }
  }

  // src/uv_link_variants.ts
  var setting2;
  function getUVSiblings(texture) {
    if (!setting2?.value || !isHytaleFormat()) return [];
    let attachment_groups = new Set(
      TextureGroup.all.filter((tg) => Collection.all.some((c) => c.name == tg.name)).map((tg) => tg.uuid)
    );
    let group = attachment_groups.has(texture.group) ? texture.group : null;
    return Texture.all.filter((t) => {
      if (t == texture || t.error || t.getUVWidth() != texture.getUVWidth()) return false;
      return group ? t.group == group : !attachment_groups.has(t.group);
    });
  }
  function mirrorOnSibling(edit, sibling) {
    let factor_x = sibling.width / sibling.getUVWidth();
    let factor_y = sibling.height / sibling.getUVHeight();
    let ctx = sibling.ctx;
    for (let { face, uv } of edit.faces) {
      let flip_x = Math.sign(face.uv[2] - face.uv[0]) * Math.sign(uv[2] - uv[0]) < 0;
      let flip_y = Math.sign(face.uv[3] - face.uv[1]) * Math.sign(uv[3] - uv[1]) < 0;
      if (!flip_x && !flip_y) continue;
      let x = Math.floor(Math.min(uv[0], uv[2]) * factor_x);
      let y = Math.floor(Math.min(uv[1], uv[3]) * factor_y);
      let w = Math.ceil(Math.abs(uv[2] - uv[0]) * factor_x) || 1;
      let h = Math.ceil(Math.abs(uv[3] - uv[1]) * factor_y) || 1;
      let region = document.createElement("canvas");
      region.width = w;
      region.height = h;
      region.getContext("2d", { willReadFrequently: true }).drawImage(sibling.canvas, x, y, w, h, 0, 0, w, h);
      ctx.save();
      ctx.clearRect(x, y, w, h);
      if (flip_x) ctx.setTransform(-1, 0, 0, 1, 2 * x + w, 0);
      else ctx.setTransform(1, 0, 0, -1, 0, 2 * y + h);
      ctx.drawImage(region, x, y);
      ctx.restore();
    }
    sibling.updateChangesAfterEdit();
  }
  function setupUVLinkVariants() {
    setting2 = new Setting("hytale_link_uv_all_textures", {
      name: "Move All Textures with UV",
      description: "In Hytale formats, Move Texture with UV also moves the pixels of every other texture that shares the UV layout: all model textures, or all textures of the same attachment",
      category: "edit",
      type: "toggle",
      value: true
    });
    track(setting2);
    let pending = null;
    let on_init = Blockbench.on("init_edit", ({ aspects, save }) => {
      pending = null;
      if (!Modes.edit || !aspects.bitmap || !aspects.uv_only || !BarItems.move_texture_with_uv.value) return;
      let texture = UVEditor.texture;
      if (!texture || !aspects.textures?.includes(texture)) return;
      let faces = [];
      for (let element of aspects.elements ?? []) {
        if (!(element instanceof Cube)) continue;
        for (let key in element.faces) {
          let face = element.faces[key];
          if (face.texture === null || face.getTexture() !== texture) continue;
          faces.push({ face, uv: face.uv.slice() });
        }
      }
      let siblings = getUVSiblings(texture);
      if (!faces.length || !siblings.length) return;
      siblings.forEach((sibling) => save.addTexture(sibling));
      pending = { save, siblings, faces };
    });
    track(on_init);
    let on_finish = Blockbench.on("finish_edit", ({ message }) => {
      let edit = pending;
      pending = null;
      if (!edit || message != "Mirror UV" || Undo.current_save !== edit.save) return;
      edit.siblings.forEach((sibling) => mirrorOnSibling(edit, sibling));
    });
    track(on_finish);
  }

  // src/nondestructive_uv_move.ts
  var activeSession = null;
  var linkedSessions = [];
  var insideUndoRedo = false;
  var sliderRotation = null;
  function shouldUseLinkedMode() {
    return !!(FORMAT_IDS.includes(Format.id) && BarItems.move_texture_with_uv?.value && UVEditor.vue?.texture);
  }
  function getPixelFactors(texture) {
    return [
      texture.width / texture.getUVWidth(),
      texture.height / texture.getUVHeight()
    ];
  }
  function allSessions() {
    return activeSession ? [activeSession, ...linkedSessions] : [];
  }
  function getLinkedTextures(texture) {
    if (activeSession?.texture === texture) return linkedSessions.map((s) => s.texture);
    return getUVSiblings(texture);
  }
  function faceKey(cubeUuid, fkey) {
    return `${cubeUuid}:${fkey}`;
  }
  function getFacePixelRect(face, factorX, factorY) {
    let rect = face.getBoundingRect();
    let x = Math.floor(rect.ax * factorX);
    let y = Math.floor(rect.ay * factorY);
    let w = Math.ceil(rect.bx * factorX) - x;
    let h = Math.ceil(rect.by * factorY) - y;
    return { x, y, w, h };
  }
  function getBoxUVPixelRect(cube, factorX, factorY) {
    let size = cube.size(void 0, Format.box_uv_float_size != true);
    let uvW = size[2] + size[0] + (size[1] ? size[2] : 0) + size[0];
    let uvH = size[2] + size[1];
    let x = Math.floor(cube.uv_offset[0] * factorX);
    let y = Math.floor(cube.uv_offset[1] * factorY);
    let w = Math.ceil((cube.uv_offset[0] + uvW) * factorX) - x;
    let h = Math.ceil((cube.uv_offset[1] + uvH) * factorY) - y;
    return { x, y, w, h };
  }
  function createCanvas(width, height) {
    let canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return [canvas, canvas.getContext("2d", { willReadFrequently: true })];
  }
  function snapshotCanvas(texture) {
    let [canvas, ctx] = createCanvas(texture.width, texture.height);
    ctx.drawImage(texture.canvas, 0, 0);
    return canvas;
  }
  function sessionFromLayers(texture, source) {
    let layers = texture.layers;
    let baseLayer = layers[0];
    texture.updateLayerChanges(false);
    let originalCanvas = snapshotCanvas(texture);
    let faceLayerMap = /* @__PURE__ */ new Map();
    for (let i = 1; i < layers.length; i++) {
      let layer = layers[i];
      if (layer.name && layer.name.includes(":")) {
        faceLayerMap.set(layer.name, layer);
      }
    }
    return {
      texture,
      source,
      originalCanvas,
      faceLayerMap,
      baseLayer
    };
  }
  function hasStaleLayers(session) {
    let [factorX, factorY] = getPixelFactors(session.texture);
    let cubes = new Map(Cube.all.map((cube) => [cube.uuid, cube]));
    return [...session.faceLayerMap].some(([key, layer]) => !layerMatchesFace(key, layer));
    function layerMatchesFace(key, layer) {
      let split = key.lastIndexOf(":");
      let cube = cubes.get(key.slice(0, split));
      let fkey = key.slice(split + 1);
      if (!cube || cube.box_uv !== (fkey === "__box__")) return false;
      let offset, rect;
      if (cube.box_uv) {
        offset = cube.uv_offset;
        rect = getBoxUVPixelRect(cube, factorX, factorY);
      } else {
        let face = cube.faces[fkey];
        if (!face || face.texture === null || face.getTexture() !== session.source) return false;
        let bounds = face.getBoundingRect();
        offset = [bounds.ax, bounds.ay];
        rect = getFacePixelRect(face, factorX, factorY);
      }
      return layer.offset[0] === Math.round(offset[0] * factorX) && layer.offset[1] === Math.round(offset[1] * factorY) && Math.abs(layer.canvas.width - rect.w) <= 1 && Math.abs(layer.canvas.height - rect.h) <= 1;
    }
  }
  function ensureSession(texture, linked) {
    let session = getSession(texture, linked);
    if (allSessions().some(hasStaleLayers)) {
      teardownSession();
      session = getSession(texture, linked);
    }
    return session;
  }
  function getSession(texture, linked) {
    if (activeSession && activeSession.texture === texture) return activeSession;
    if (activeSession && activeSession.texture !== texture) {
      bakeSession();
    }
    activeSession = newSession(texture, texture);
    linkedSessions = linked.map((t) => newSession(t, texture));
    return activeSession;
  }
  function enableLayers(texture) {
    texture.layers_enabled = true;
    if (texture.layers.length) return;
    let layer = new TextureLayer({}, texture);
    layer.setSize(texture.width, texture.height);
    layer.ctx.putImageData(texture.ctx.getImageData(0, 0, texture.width, texture.height), 0, 0);
    layer.addForEditing();
  }
  var layerPanelsStale = false;
  function refreshLayerPanels() {
    if (!layerPanelsStale) return;
    layerPanelsStale = false;
    updateInterfacePanels();
    BARS.updateConditions();
  }
  function newSession(texture, source) {
    if (texture.layers_enabled) {
      return sessionFromLayers(texture, source);
    }
    let originalCanvas = snapshotCanvas(texture);
    enableLayers(texture);
    if (texture === source || texture === Texture.selected) layerPanelsStale = true;
    let baseLayer = texture.layers[0];
    return {
      texture,
      source,
      originalCanvas,
      faceLayerMap: /* @__PURE__ */ new Map(),
      baseLayer
    };
  }
  function switchSessionTo(texture) {
    let next = linkedSessions.find((s) => s.texture === texture);
    if (!activeSession || !next) return false;
    linkedSessions = [activeSession, ...linkedSessions.filter((s) => s !== next)];
    activeSession = next;
    for (let s of allSessions()) s.source = texture;
    return true;
  }
  function rectsOverlap(a, b) {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  }
  function getNonDraggedRects(draggedKeys, factorX, factorY) {
    let rects = [];
    for (let cube of Cube.all) {
      if (!cube.visibility) continue;
      if (cube.box_uv) {
        let key = faceKey(cube.uuid, "__box__");
        if (draggedKeys.has(key)) continue;
        rects.push({ rect: getBoxUVPixelRect(cube, factorX, factorY) });
      } else {
        for (let fkey in cube.faces) {
          let face = cube.faces[fkey];
          if (face.texture === null) continue;
          let key = faceKey(cube.uuid, fkey);
          if (draggedKeys.has(key)) continue;
          rects.push({ rect: getFacePixelRect(face, factorX, factorY), face });
        }
      }
    }
    return rects;
  }
  function ensureFaceLayer(session, cube, layerKey, pixelRect, overlappingRects = []) {
    if (session.faceLayerMap.has(layerKey)) return;
    if (pixelRect.w <= 0 || pixelRect.h <= 0) return;
    let layer = new TextureLayer(
      { offset: [pixelRect.x, pixelRect.y] },
      session.texture
    );
    layer.setSize(pixelRect.w, pixelRect.h);
    layer.ctx.drawImage(
      session.originalCanvas,
      pixelRect.x,
      pixelRect.y,
      pixelRect.w,
      pixelRect.h,
      0,
      0,
      pixelRect.w,
      pixelRect.h
    );
    let baseOffX = session.baseLayer.offset[0];
    let baseOffY = session.baseLayer.offset[1];
    session.baseLayer.ctx.clearRect(
      pixelRect.x - baseOffX,
      pixelRect.y - baseOffY,
      pixelRect.w,
      pixelRect.h
    );
    for (let other of overlappingRects) {
      let ix = Math.max(pixelRect.x, other.x);
      let iy = Math.max(pixelRect.y, other.y);
      let iw = Math.min(pixelRect.x + pixelRect.w, other.x + other.w) - ix;
      let ih = Math.min(pixelRect.y + pixelRect.h, other.y + other.h) - iy;
      if (iw <= 0 || ih <= 0) continue;
      session.baseLayer.ctx.drawImage(
        session.originalCanvas,
        ix,
        iy,
        iw,
        ih,
        ix - baseOffX,
        iy - baseOffY,
        iw,
        ih
      );
    }
    layer.name = layerKey;
    layer.addForEditing();
    session.faceLayerMap.set(layerKey, layer);
  }
  function createLayersForDraggedFaces(session, elements) {
    let texture = session.source;
    let [factorX, factorY] = getPixelFactors(session.texture);
    let draggedKeys = /* @__PURE__ */ new Set();
    for (let el of elements) {
      if (!(el instanceof Cube)) continue;
      if (el.box_uv) {
        draggedKeys.add(faceKey(el.uuid, "__box__"));
      } else {
        let selectedFaces = UVEditor.getSelectedFaces(el);
        for (let fkey of selectedFaces) {
          let face = el.faces[fkey];
          if (!face || face.texture === null) continue;
          if (face.getTexture() !== texture) continue;
          draggedKeys.add(faceKey(el.uuid, fkey));
        }
      }
    }
    let otherRects;
    let textures = /* @__PURE__ */ new Map();
    let hasTexture = (face) => {
      let key = face.cube.uuid + ":" + face.texture;
      if (!textures.has(key)) textures.set(key, face.getTexture());
      return textures.get(key) === texture;
    };
    let getOverlaps = (key, pixelRect) => {
      if (session.faceLayerMap.has(key)) return [];
      otherRects ??= getNonDraggedRects(draggedKeys, factorX, factorY);
      return otherRects.filter((other) => rectsOverlap(pixelRect, other.rect) && (!other.face || hasTexture(other.face))).map((other) => other.rect);
    };
    for (let el of elements) {
      if (!(el instanceof Cube)) continue;
      if (el.box_uv) {
        let key = faceKey(el.uuid, "__box__");
        let pixelRect = getBoxUVPixelRect(el, factorX, factorY);
        ensureFaceLayer(session, el, key, pixelRect, getOverlaps(key, pixelRect));
      } else {
        let selectedFaces = UVEditor.getSelectedFaces(el);
        for (let fkey of selectedFaces) {
          let face = el.faces[fkey];
          if (!face || face.texture === null) continue;
          if (face.getTexture() !== texture) continue;
          let key = faceKey(el.uuid, fkey);
          let pixelRect = getFacePixelRect(face, factorX, factorY);
          ensureFaceLayer(session, el, key, pixelRect, getOverlaps(key, pixelRect));
        }
      }
    }
  }
  function bringDraggedLayersToTop(session, elements) {
    let draggedLayers = [];
    for (let el of elements) {
      if (!(el instanceof Cube)) continue;
      if (el.box_uv) {
        let layer = session.faceLayerMap.get(faceKey(el.uuid, "__box__"));
        if (layer) draggedLayers.push(layer);
      } else {
        let selectedFaces = UVEditor.getSelectedFaces(el);
        for (let fkey of selectedFaces) {
          let layer = session.faceLayerMap.get(faceKey(el.uuid, fkey));
          if (layer) draggedLayers.push(layer);
        }
      }
    }
    let layers = session.texture.layers;
    for (let layer of draggedLayers) {
      let idx = layers.indexOf(layer);
      if (idx > -1) layers.splice(idx, 1);
    }
    layers.push(...draggedLayers);
  }
  function syncLayerOffsets(session, elements) {
    let [factorX, factorY] = getPixelFactors(session.texture);
    for (let el of elements) {
      if (!(el instanceof Cube)) continue;
      if (el.box_uv) {
        let key = faceKey(el.uuid, "__box__");
        let layer = session.faceLayerMap.get(key);
        if (layer) {
          layer.offset[0] = Math.round(el.uv_offset[0] * factorX);
          layer.offset[1] = Math.round(el.uv_offset[1] * factorY);
        }
      } else {
        let selectedFaces = UVEditor.getSelectedFaces(el);
        for (let fkey of selectedFaces) {
          let key = faceKey(el.uuid, fkey);
          let layer = session.faceLayerMap.get(key);
          if (!layer) continue;
          let face = el.faces[fkey];
          let rect = face.getBoundingRect();
          layer.offset[0] = Math.round(rect.ax * factorX);
          layer.offset[1] = Math.round(rect.ay * factorY);
        }
      }
    }
  }
  function flattenTexture(texture) {
    if (!texture.layers_enabled) return;
    texture.updateLayerChanges(true);
    let [composited, composited_ctx] = createCanvas(texture.width, texture.height);
    composited_ctx.drawImage(texture.canvas, 0, 0);
    while (texture.layers.length) {
      texture.layers[0].remove(false);
    }
    texture.layers_enabled = false;
    texture.selected_layer = null;
    let ctx = texture.ctx;
    ctx.clearRect(0, 0, texture.width, texture.height);
    ctx.drawImage(composited, 0, 0);
    texture.updateChangesAfterEdit();
  }
  function bakeSession() {
    if (!activeSession) return;
    let textures = allSessions().map((s) => s.texture);
    Undo.initEdit({ textures, bitmap: true });
    textures.forEach(flattenTexture);
    Undo.finishEdit("Bake linked UV layout");
    activeSession = null;
    linkedSessions = [];
  }
  function teardownSession() {
    if (!activeSession) return;
    let textures = allSessions().map((s) => s.texture);
    activeSession = null;
    linkedSessions = [];
    textures.forEach(flattenTexture);
  }
  function rotateCanvasByDegrees(source, degrees) {
    let norm = (degrees % 360 + 360) % 360;
    let sw = source.width, sh = source.height;
    let quarter = norm === 90 || norm === 270;
    let [result, ctx] = createCanvas(quarter ? sh : sw, quarter ? sw : sh);
    if (norm === 0) {
      ctx.drawImage(source, 0, 0);
      return result;
    }
    ctx.translate(result.width / 2, result.height / 2);
    ctx.rotate(-norm * Math.PI / 180);
    ctx.drawImage(source, -sw / 2, -sh / 2);
    return result;
  }
  function captureLayerSnapshotsForRotation(session) {
    let snapshots = /* @__PURE__ */ new Map();
    for (let el of UVEditor.getMappableElements()) {
      if (!(el instanceof Cube)) continue;
      for (let fkey of UVEditor.getSelectedFaces(el)) {
        let key = faceKey(el.uuid, fkey);
        let layer = session.faceLayerMap.get(key);
        if (!layer) continue;
        let [canvas, ctx] = createCanvas(layer.canvas.width, layer.canvas.height);
        ctx.drawImage(layer.canvas, 0, 0);
        snapshots.set(key, { canvas });
      }
    }
    return snapshots;
  }
  function beginLayerRotation(group) {
    let texture = UVEditor.texture;
    if (!shouldUseLinkedMode() || !texture) return null;
    let elements = UVEditor.getMappableElements();
    let linked = getLinkedTextures(texture);
    linked.forEach((t) => Undo.current_save?.addTexture(t));
    ensureSession(texture, linked);
    allSessions().forEach((s) => createLayersForDraggedFaces(s, elements));
    let snapshots = new Map(allSessions().map((s) => [s, captureLayerSnapshotsForRotation(s)]));
    return { snapshots, keys: getUVGroupFaceKeys(group), degrees: 0 };
  }
  function rotateUVGroup(group, layers, degrees) {
    applyUVGroupRotation(group, degrees);
    if (layers) {
      layers.degrees = degrees;
      applyLayerRotations(layers.snapshots, (key) => layers.keys.has(key) ? degrees : 0, true);
      UVEditor.texture?.updateLayerChanges(false);
    }
  }
  function finishLayerRotation(layers) {
    if (!layers) return;
    let variants = new Map([...layers.snapshots].filter(([session]) => session !== activeSession));
    applyLayerRotations(variants, (key) => layers.keys.has(key) ? layers.degrees : 0);
    layers.snapshots.forEach((_, session) => session.texture.updateLayerChanges(true));
  }
  function applyLayerRotations(snapshots, getDegrees, live = false) {
    for (let [session, session_snapshots] of snapshots) {
      if (live && session !== activeSession) continue;
      for (let [key, snapshot] of session_snapshots) {
        let layer = session.faceLayerMap.get(key);
        if (!layer) continue;
        let degrees = getDegrees(key);
        let rotated = rotateCanvasByDegrees(snapshot.canvas, degrees);
        layer.setSize(rotated.width, rotated.height);
        layer.ctx.drawImage(rotated, 0, 0);
      }
      syncLayerOffsets(session, UVEditor.getMappableElements());
    }
  }
  function hytaleRotateFace(event, group) {
    let me = event;
    if (me.which === 2 || me.which === 3) return;
    event.stopPropagation();
    window.convertTouchEvent(event);
    let elements = UVEditor.getMappableElements();
    let texture = UVEditor.texture;
    let linked = shouldUseLinkedMode() && !!texture;
    Undo.initEdit({
      elements,
      uv_only: true,
      bitmap: linked,
      textures: linked && texture ? [texture] : void 0
    });
    let layers = beginLayerRotation(group);
    let frameOffset = $(this.$refs.frame).offset();
    let pixelSize = UVEditor.getUVPixelSize();
    let centerOnScreen = [
      group.center[0] * pixelSize + frameOffset.left,
      group.center[1] * pixelSize + frameOffset.top
    ];
    let lastAngle;
    let originalAngle;
    let cumulativeRotation = 0;
    let scope = this;
    let dragging = false;
    let drag = (e1) => {
      window.convertTouchEvent(e1);
      let me1 = e1;
      let angle = Math.atan2(
        me1.clientY - centerOnScreen[1],
        me1.clientX - centerOnScreen[0]
      );
      angle = Math.round(Math.radToDeg(angle) / 90) * 90;
      if (originalAngle === void 0) originalAngle = angle;
      angle -= originalAngle;
      if (lastAngle === void 0) lastAngle = angle;
      if (Math.abs(angle - lastAngle) > 300) lastAngle = angle;
      if (angle !== lastAngle) {
        scope.helper_lines.x = scope.helper_lines.y = -1;
        let rotationStep = 90 * Math.sign(lastAngle - angle);
        cumulativeRotation = (cumulativeRotation + rotationStep + 360) % 360;
        rotateUVGroup(group, layers, cumulativeRotation);
        lastAngle = angle;
        UVEditor.loadData();
        UVEditor.vue.$forceUpdate();
        Canvas.updateView({ elements, element_aspects: { uv: true } });
        scope.dragging_uv = true;
        dragging = true;
      }
    };
    let stop = () => {
      window.removeEventListeners(document, "mousemove touchmove", drag);
      window.removeEventListeners(document, "mouseup touchend", stop);
      scope.helper_lines.x = scope.helper_lines.y = -1;
      if (dragging) {
        finishLayerRotation(layers);
        UVEditor.disableAutoUV();
        Undo.finishEdit("Rotate UV");
        setTimeout(() => scope.dragging_uv = false, 10);
      } else {
        Undo.cancelEdit();
      }
    };
    window.addEventListeners(document, "mousemove touchmove", drag);
    window.addEventListeners(document, "mouseup touchend", stop);
  }
  function captureDraggedUVs(elements) {
    let uvs = [];
    for (let el of elements) {
      if (!(el instanceof Cube)) continue;
      if (el.box_uv) {
        uvs.push([el.uv_offset, el.uv_offset.slice()]);
      } else {
        for (let fkey of UVEditor.getSelectedFaces(el)) {
          let face = el.faces[fkey];
          if (face) uvs.push([face.uv, face.uv.slice()]);
        }
      }
    }
    return uvs;
  }
  function restoreDraggedUVs(uvs) {
    for (let [target, values] of uvs) {
      values.forEach((value, i) => target[i] = value);
    }
  }
  function linkedDragFace(element, face_key, event) {
    if (event.which == 2 || event.which == 3) return;
    if (element && !element.selected) {
      element.select(event);
      UVEditor.getSelectedFaces(element, true).empty();
    }
    let me = event;
    let addToSelection = me.shiftKey || me.ctrlOrCmd || Pressing.overrides?.shift || Pressing.overrides?.ctrl;
    if (element && face_key && !addToSelection) {
      let currentFaces = UVEditor.getSelectedFaces(element);
      if (!currentFaces.includes(face_key)) {
        for (let el of UVEditor.getMappableElements()) {
          if (el === element) continue;
          let faces = UVEditor.getSelectedFaces(el, true);
          if (faces?.length) faces.empty?.() || faces.splice(0);
        }
      }
    }
    if (element && face_key) this.selectFace(element, face_key, event, true);
    let elements = UVEditor.getMappableElements();
    let texture = this.texture;
    if (!texture) return;
    let linked = getLinkedTextures(texture);
    Undo.initEdit({ elements, uv_only: true });
    let started = false;
    let session;
    let startUVs;
    this.drag({
      event,
      snap: UVEditor.isBoxUV() ? 1 : void 0,
      onDrag: (diff_x, diff_y) => {
        if (!started) {
          started = true;
          Undo.initEdit({
            elements,
            uv_only: true,
            bitmap: true,
            textures: [texture, ...linked]
          });
          session = ensureSession(texture, linked);
          startUVs = captureDraggedUVs(elements);
          createLayersForDraggedFaces(session, elements);
          bringDraggedLayersToTop(session, elements);
        }
        elements.forEach((el) => {
          if (el.box_uv) {
            let size = el.size(void 0, Format.box_uv_float_size != true);
            let uv_size = [
              size[2] + size[0] + (size[1] ? size[2] : 0) + size[0],
              size[2] + size[1]
            ];
            if (UVEditor.isUVClamped()) {
              diff_x = Math.clamp(diff_x, -el.uv_offset[0] - (size[1] ? 0 : size[2]), UVEditor.getUVWidth() - el.uv_offset[0] - uv_size[0]);
              diff_y = Math.clamp(diff_y, -el.uv_offset[1] - (size[0] ? 0 : size[2]), UVEditor.getUVHeight() - el.uv_offset[1] - uv_size[1]);
            }
          } else {
            if (UVEditor.isUVClamped()) {
              UVEditor.getSelectedFaces(el).forEach((key) => {
                let face = el.faces[key];
                if (face && el.getTypeBehavior?.("cube_faces") && face.texture !== null) {
                  diff_x = Math.clamp(diff_x, -face.uv[0], UVEditor.getUVWidth() - face.uv[0]);
                  diff_y = Math.clamp(diff_y, -face.uv[1], UVEditor.getUVHeight() - face.uv[1]);
                  diff_x = Math.clamp(diff_x, -face.uv[2], UVEditor.getUVWidth() - face.uv[2]);
                  diff_y = Math.clamp(diff_y, -face.uv[3], UVEditor.getUVHeight() - face.uv[3]);
                }
              });
            }
          }
        });
        elements.forEach((el) => {
          if (el.box_uv) {
            el.uv_offset[0] = Math.floor(el.uv_offset[0] + diff_x);
            el.uv_offset[1] = Math.floor(el.uv_offset[1] + diff_y);
          } else {
            UVEditor.getSelectedFaces(el).forEach((key) => {
              let face = el.faces[key];
              if (face instanceof CubeFace && face.texture !== null) {
                face.uv[0] += diff_x;
                face.uv[1] += diff_y;
                face.uv[2] += diff_x;
                face.uv[3] += diff_y;
              }
            });
          }
        });
        if (session) {
          allSessions().forEach((s) => syncLayerOffsets(s, elements));
          texture.updateLayerChanges(false);
        }
        return [diff_x, diff_y];
      },
      onEnd: () => {
        UVEditor.disableAutoUV();
        if (session) {
          if (startUVs && linkedSessions.length) {
            let endUVs = captureDraggedUVs(elements);
            restoreDraggedUVs(startUVs);
            for (let s of linkedSessions) {
              createLayersForDraggedFaces(s, elements);
              bringDraggedLayersToTop(s, elements);
            }
            restoreDraggedUVs(endUVs);
            linkedSessions.forEach((s) => syncLayerOffsets(s, elements));
          }
          allSessions().forEach((s) => s.texture.updateLayerChanges(true));
        }
        Canvas.updateView({ elements, element_aspects: { uv: true } });
        Undo.finishEdit("Move UV");
      },
      onAbort: refreshLayerPanels
    });
  }
  function getSelectedFaceKey() {
    if (!activeSession) return null;
    let elements = UVEditor.getMappableElements();
    for (let el of elements) {
      if (!(el instanceof Cube)) continue;
      let selected2 = UVEditor.getSelectedFaces(el);
      if (selected2.length) {
        if (el.box_uv) {
          return faceKey(el.uuid, "__box__");
        }
        return faceKey(el.uuid, selected2[0]);
      }
    }
    return null;
  }
  function moveFaceLayer(direction) {
    if (!activeSession) return;
    let key = getSelectedFaceKey();
    if (!key) return;
    let face_key = key;
    let sessions = allSessions().filter((s) => {
      let layer = s.faceLayerMap.get(face_key);
      let layers = s.texture.layers;
      let targetIdx = layer ? layers.indexOf(layer) + direction : -1;
      return targetIdx >= 1 && targetIdx < layers.length;
    });
    if (!sessions.length) return;
    Undo.initEdit({ textures: sessions.map((s) => s.texture), bitmap: true });
    for (let s of sessions) {
      let layers = s.texture.layers;
      let idx = layers.indexOf(s.faceLayerMap.get(face_key));
      [layers[idx], layers[idx + direction]] = [layers[idx + direction], layers[idx]];
      s.texture.updateLayerChanges(true);
    }
    Undo.finishEdit("Reorder UV face layer");
  }
  function setupNondestructiveUVMove() {
    let vue = UVEditor.vue;
    let originalDragFace = vue.dragFace;
    vue.dragFace = function(element, face_key, event) {
      if (shouldUseLinkedMode()) {
        return linkedDragFace.call(this, element, face_key, event);
      }
      return originalDragFace.call(this, element, face_key, event);
    };
    track({
      delete() {
        vue.dragFace = originalDragFace;
      }
    });
    let originalRotateFace = vue.rotateFace;
    vue.rotateFace = function(event) {
      if (isHytaleFormat()) {
        let group = captureUVGroupRotation();
        if (group) return hytaleRotateFace.call(this, event, group);
        if (shouldUseLinkedMode()) return;
      }
      return originalRotateFace.call(this, event);
    };
    track({
      delete() {
        vue.rotateFace = originalRotateFace;
      }
    });
    let rotationSlider = BarItems.uv_rotation;
    let originalRotate = UVEditor.rotate;
    if (rotationSlider) {
      let originalOnBefore = rotationSlider.onBefore;
      let originalOnAfter = rotationSlider.onAfter;
      let beginSliderRotation = (start, args) => {
        if (sliderRotation) finishLayerRotation(sliderRotation.layers);
        originalOnBefore?.apply(rotationSlider, args);
        UVEditor._originalPixels = null;
        let group = captureUVGroupRotation();
        sliderRotation = { group, start, layers: group ? beginLayerRotation(group) : null };
      };
      rotationSlider.onBefore = function(...args) {
        if (!isHytaleFormat()) return originalOnBefore?.apply(this, args);
        beginSliderRotation(parseInt(rotationSlider.get()) || 0, args);
      };
      rotationSlider.onAfter = function(...args) {
        finishLayerRotation(sliderRotation?.layers ?? null);
        sliderRotation = null;
        return originalOnAfter?.apply(this, args);
      };
      UVEditor.rotate = function(...args) {
        if (args.length || !isHytaleFormat()) return originalRotate.apply(UVEditor, args);
        if (!sliderRotation) beginSliderRotation(UVEditor.getReferenceFace()?.rotation || 0, []);
        let { group, start, layers } = sliderRotation;
        if (!group) return originalRotate.apply(UVEditor, args);
        let value = parseInt(rotationSlider.get()) || 0;
        rotateUVGroup(group, layers, value - start);
        UVEditor.loadData();
        rotationSlider.set(value);
      };
      track({
        delete() {
          rotationSlider.onBefore = originalOnBefore;
          rotationSlider.onAfter = originalOnAfter;
          UVEditor.rotate = originalRotate;
        }
      });
    }
    let originalSetRotation = UVEditor.setRotation;
    UVEditor.setRotation = function(value) {
      let group = captureUVGroupRotation();
      if (!group) return originalSetRotation.call(UVEditor, value);
      let reference = UVEditor.getReferenceFace();
      let start = (group.faces.find(({ face }) => face === reference) ?? group.faces[0]).rotation;
      let texture = UVEditor.texture;
      let layers = null;
      if (shouldUseLinkedMode() && texture && Undo.current_save) {
        Undo.cancelEdit();
        Undo.initEdit({ elements: UVEditor.getMappableElements(), uv_only: true, bitmap: true, textures: [texture] });
        layers = beginLayerRotation(group);
      }
      rotateUVGroup(group, layers, parseInt(String(value)) - start);
      finishLayerRotation(layers);
      UVEditor.loadData();
    };
    track({
      delete() {
        UVEditor.setRotation = originalSetRotation;
      }
    });
    let bakeAction = new Action("hytale_bake_uv_texture", {
      name: "Bake UV Layout",
      icon: "layers_clear",
      category: "uv",
      condition: { formats: FORMAT_IDS, modes: ["edit"] },
      click: () => bakeAll()
    });
    track(bakeAction);
    Toolbars.uv_editor?.add(bakeAction, 2);
    let moveUpAction = new Action("hytale_uv_face_up", {
      name: "Move UV Face Up",
      icon: "arrow_upward",
      category: "uv",
      condition: { formats: FORMAT_IDS, modes: ["edit"] },
      click: () => moveFaceLayer(1)
    });
    track(moveUpAction);
    Toolbars.uv_editor?.add(moveUpAction, 3);
    let moveDownAction = new Action("hytale_uv_face_down", {
      name: "Move UV Face Down",
      icon: "arrow_downward",
      category: "uv",
      condition: { formats: FORMAT_IDS, modes: ["edit"] },
      click: () => moveFaceLayer(-1)
    });
    track(moveDownAction);
    Toolbars.uv_editor?.add(moveDownAction, 4);
    function onUndoRedo() {
      insideUndoRedo = true;
      activeSession = null;
      linkedSessions = [];
      insideUndoRedo = false;
    }
    track(Blockbench.on("finished_edit", refreshLayerPanels));
    let undoListener = Blockbench.on("undo", onUndoRedo);
    track(undoListener);
    let redoListener = Blockbench.on("redo", onUndoRedo);
    track(redoListener);
    function bakeAll() {
      activeSession = null;
      linkedSessions = [];
      let textures = Texture.all.filter((tex) => tex.layers_enabled);
      if (!textures.length) return;
      Undo.initEdit({ textures, bitmap: true });
      textures.forEach(flattenTexture);
      Undo.finishEdit("Bake linked UV layout");
    }
    let unwatchTexture = null;
    function setupTextureWatcher() {
      if (unwatchTexture) unwatchTexture();
      let vueInst = UVEditor.vue;
      if (vueInst?.$watch) {
        unwatchTexture = vueInst.$watch("texture", (texture) => {
          if (insideUndoRedo) return;
          if (texture && switchSessionTo(texture)) return;
          activeSession = null;
          linkedSessions = [];
        });
      }
    }
    setupTextureWatcher();
    track({
      delete() {
        if (unwatchTexture) unwatchTexture();
      }
    });
    let modeListener = Blockbench.on("select_mode", () => {
      if (insideUndoRedo) return;
      bakeAll();
    });
    track(modeListener);
    track({
      delete() {
        try {
          teardownSession();
        } catch (_) {
        }
      }
    });
  }

  // src/uv_select.ts
  function setupUVSelect() {
    let style = document.createElement("style");
    style.textContent = ".cube_uv_face.unselected, .cube_box_uv.unselected { pointer-events: auto !important; cursor: pointer; }";
    style.disabled = Modes.paint;
    document.head.appendChild(style);
    track({ delete() {
      style.remove();
    } });
    track(Blockbench.on("select_mode", () => {
      style.disabled = Modes.paint;
    }));
  }

  // src/uv_fill.ts
  function setupUVFill() {
    const originalUseFilltool = Painter.useFilltool;
    Painter.useFilltool = function(texture, ctx, x, y, area) {
      const fill_mode = BarItems.fill_mode.get();
      const element = Painter.current.element;
      if (!element) {
        const hit = findFaceAtUV(texture, x, y, area.uvFactorX, area.uvFactorY);
        if (hit) {
          if (fill_mode === "face" || fill_mode === "element") {
            Painter.current.element = hit.element;
            Painter.current.face = hit.faceKey;
          } else if (fill_mode === "color" || fill_mode === "color_connected") {
            const r = hit.region;
            area = { ...area, rect: [r.minX, r.minY, r.maxX, r.maxY], w: r.maxX - r.minX, h: r.maxY - r.minY };
          }
        }
      }
      return originalUseFilltool.call(Painter, texture, ctx, x, y, area);
    };
    track({
      delete() {
        Painter.useFilltool = originalUseFilltool;
      }
    });
  }
  function findFaceAtUV(texture, x, y, uvFactorX, uvFactorY) {
    const animOffset = texture.display_height * texture.currentFrame;
    for (const cube of Cube.all) {
      for (const faceKey2 in cube.faces) {
        const face = cube.faces[faceKey2];
        const faceTexture = face.getTexture();
        if (!faceTexture || Painter.getTextureToEdit(faceTexture) !== texture) continue;
        const uv = face.uv;
        if (!uv) continue;
        const minX = Math.floor(Math.min(uv[0], uv[2]) * uvFactorX);
        const maxX = Math.ceil(Math.max(uv[0], uv[2]) * uvFactorX);
        const minY = Math.floor(Math.min(uv[1], uv[3]) * uvFactorY) + animOffset;
        const maxY = Math.ceil(Math.max(uv[1], uv[3]) * uvFactorY) + animOffset;
        if (x >= minX && x < maxX && y >= minY && y < maxY) {
          return { element: cube, faceKey: faceKey2, region: { minX, minY, maxX, maxY } };
        }
      }
    }
    for (const mesh of Mesh.all) {
      for (const faceKey2 in mesh.faces) {
        const face = mesh.faces[faceKey2];
        const faceTexture = face.getTexture();
        if (!faceTexture || Painter.getTextureToEdit(faceTexture) !== texture) continue;
        if (face.vertices.length < 3) continue;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const vkey in face.uv) {
          const uv = face.uv[vkey];
          minX = Math.min(minX, uv[0] * uvFactorX);
          maxX = Math.max(maxX, uv[0] * uvFactorX);
          minY = Math.min(minY, uv[1] * uvFactorY);
          maxY = Math.max(maxY, uv[1] * uvFactorY);
        }
        minX = Math.floor(minX);
        minY = Math.floor(minY) + animOffset;
        maxX = Math.ceil(maxX);
        maxY = Math.ceil(maxY) + animOffset;
        if (x >= minX && x < maxX && y >= minY && y < maxY) {
          return { element: mesh, faceKey: faceKey2, region: { minX, minY, maxX, maxY } };
        }
      }
    }
    return null;
  }

  // src/eraser_lock_alpha.ts
  function setupEraserLockAlpha() {
    const painter = Painter;
    function withoutLockAlpha(callback) {
      const lock_alpha = painter.lock_alpha;
      painter.lock_alpha = false;
      try {
        return callback();
      } finally {
        painter.lock_alpha = lock_alpha;
      }
    }
    const brush = BarItems.eraser.brush;
    const originalChangePixel = brush.changePixel;
    brush.changePixel = function(...args) {
      if (!isHytaleFormat()) return originalChangePixel.apply(this, args);
      return withoutLockAlpha(() => originalChangePixel.apply(this, args));
    };
    const originalRaycast = Preview.prototype.raycast;
    Preview.prototype.raycast = function(...args) {
      if (!isHytaleFormat() || Toolbox.selected !== BarItems.eraser) return originalRaycast.apply(this, args);
      return withoutLockAlpha(() => originalRaycast.apply(this, args));
    };
    track({
      delete() {
        brush.changePixel = originalChangePixel;
        Preview.prototype.raycast = originalRaycast;
      }
    });
  }

  // src/ui_tweaks.ts
  function setupUITweaks() {
    let setting3 = new Setting("hytale_sync_sidebar_width", {
      name: "Sync Sidebar Width",
      description: "Sync the width of the sidebars and size of some panels between Edit and Paint mode",
      category: "interface",
      type: "toggle",
      value: false
    });
    track(setting3);
    let previous_mode = null;
    let previous_data = null;
    let previous_uv_panel_data = null;
    track(Blockbench.on("unselect_mode", ({ mode }) => {
      previous_mode = mode.id;
      previous_data = Interface.getModeData();
      previous_uv_panel_data = Panels.uv.position_data;
    }));
    track(Blockbench.on("select_mode", ({ mode }) => {
      if (!setting3.value) return;
      if (!previous_data) return;
      if (mode.id == "edit" && previous_mode == "paint" || mode.id == "paint" && previous_mode == "edit") {
        Object.assign(Interface.getModeData(), previous_data);
        if (previous_uv_panel_data) {
          Object.assign(Panels.uv.position_data, previous_uv_panel_data);
        }
      }
    }));
    const GREEN = 2156858;
    track(Blockbench.on("update_selection", () => {
      if (isHytaleFormat() && Group.first_selected && Outliner.selected[0]) {
        Canvas.outlineMaterial.color.set(GREEN);
      } else {
        Canvas.outlineMaterial.color.copy(gizmo_colors.outline);
      }
    }));
  }

  // src/references/first_person_player.json
  var first_person_player_default = {
    nodes: [
      {
        id: "1",
        name: "R-Arm",
        position: { x: 0, y: 0, z: -32 },
        orientation: { x: 0, y: 0, z: 0, w: 1 },
        shape: {
          type: "box",
          offset: { x: -1, y: -8, z: 0 },
          stretch: { x: 0.98, y: 1, z: 1 },
          settings: {
            isPiece: false,
            size: { x: 8, y: 20, z: 12 }
          },
          textureLayout: {
            back: {
              offset: { x: 149, y: 12 },
              mirror: { x: false, y: false },
              angle: 0
            },
            right: {
              offset: { x: 137, y: 12 },
              mirror: { x: false, y: false },
              angle: 0
            },
            front: {
              offset: { x: 129, y: 12 },
              mirror: { x: false, y: false },
              angle: 0
            },
            left: {
              offset: { x: 117, y: 12 },
              mirror: { x: false, y: false },
              angle: 0
            },
            top: {
              offset: { x: 117, y: 12 },
              mirror: { x: true, y: true },
              angle: 90
            },
            bottom: {
              offset: { x: 137, y: 0 },
              mirror: { x: false, y: false },
              angle: 0
            }
          },
          unwrapMode: "custom",
          visible: true,
          doubleSided: false,
          shadingMode: "standard"
        },
        children: [
          {
            id: "2",
            name: "R-Forearm",
            position: { x: 0, y: -10, z: -1 },
            orientation: { x: 0, y: 0, z: 0, w: 1 },
            shape: {
              type: "box",
              offset: { x: 6e-5, y: -8.00025, z: 1.00001 },
              stretch: { x: 1, y: 1, z: 1 },
              settings: {
                isPiece: false,
                size: { x: 8, y: 16, z: 12 }
              },
              textureLayout: {
                back: {
                  offset: { x: 149, y: 32 },
                  mirror: { x: false, y: false },
                  angle: 0
                },
                right: {
                  offset: { x: 137, y: 32 },
                  mirror: { x: false, y: false },
                  angle: 0
                },
                front: {
                  offset: { x: 129, y: 32 },
                  mirror: { x: false, y: false },
                  angle: 0
                },
                left: {
                  offset: { x: 117, y: 32 },
                  mirror: { x: false, y: false },
                  angle: 0
                },
                top: {
                  offset: { x: 149, y: 20 },
                  mirror: { x: false, y: false },
                  angle: 0
                },
                bottom: {
                  offset: { x: 139, y: 18 },
                  mirror: { x: false, y: false },
                  angle: 0
                }
              },
              unwrapMode: "custom",
              visible: true,
              doubleSided: false,
              shadingMode: "standard"
            },
            children: [
              {
                id: "3",
                name: "R-Hand",
                position: { x: 0, y: -8, z: 0 },
                orientation: { x: 0, y: 0, z: 0, w: 1 },
                shape: {
                  type: "box",
                  offset: { x: 0, y: -5, z: 0 },
                  stretch: { x: 1, y: 1, z: 1 },
                  settings: {
                    isPiece: false,
                    size: { x: 10, y: 12, z: 14 }
                  },
                  textureLayout: {
                    back: {
                      offset: { x: 165, y: 48 },
                      mirror: { x: true, y: false },
                      angle: 0
                    },
                    right: {
                      offset: { x: 141, y: 48 },
                      mirror: { x: false, y: false },
                      angle: 0
                    },
                    front: {
                      offset: { x: 131, y: 48 },
                      mirror: { x: false, y: false },
                      angle: 0
                    },
                    left: {
                      offset: { x: 117, y: 48 },
                      mirror: { x: false, y: false },
                      angle: 0
                    },
                    top: {
                      offset: { x: 118, y: 33 },
                      mirror: { x: false, y: false },
                      angle: 0
                    },
                    bottom: {
                      offset: { x: 204, y: 60 },
                      mirror: { x: true, y: true },
                      angle: 270
                    }
                  },
                  unwrapMode: "custom",
                  visible: true,
                  doubleSided: false,
                  shadingMode: "standard"
                },
                children: [
                  {
                    id: "4",
                    name: "R-Attachment",
                    position: { x: 0, y: -1, z: 0 },
                    orientation: { x: 0.70711, y: 0, z: 0, w: 0.70711 },
                    shape: {
                      type: "none",
                      offset: { x: 0, y: 0, z: 0 },
                      stretch: { x: 1, y: 1, z: 1 },
                      settings: {
                        isPiece: false
                      },
                      textureLayout: {},
                      unwrapMode: "custom",
                      visible: true,
                      doubleSided: false,
                      shadingMode: "flat"
                    }
                  }
                ]
              }
            ]
          }
        ]
      },
      {
        id: "5",
        name: "L-Arm",
        position: { x: 0, y: 0, z: -32 },
        orientation: { x: 0, y: 0, z: 0, w: 1 },
        shape: {
          type: "box",
          offset: { x: 1, y: -8, z: 0 },
          stretch: { x: -0.98, y: 1, z: 1 },
          settings: {
            isPiece: false,
            size: { x: 8, y: 20, z: 12 }
          },
          textureLayout: {
            back: {
              offset: { x: 198, y: 12 },
              mirror: { x: false, y: false },
              angle: 0
            },
            right: {
              offset: { x: 186, y: 12 },
              mirror: { x: false, y: false },
              angle: 0
            },
            front: {
              offset: { x: 178, y: 12 },
              mirror: { x: false, y: false },
              angle: 0
            },
            left: {
              offset: { x: 166, y: 12 },
              mirror: { x: false, y: false },
              angle: 0
            },
            top: {
              offset: { x: 166, y: 12 },
              mirror: { x: true, y: true },
              angle: 90
            },
            bottom: {
              offset: { x: 186, y: 0 },
              mirror: { x: false, y: false },
              angle: 0
            }
          },
          unwrapMode: "custom",
          visible: true,
          doubleSided: false,
          shadingMode: "standard"
        },
        children: [
          {
            id: "6",
            name: "L-Forearm",
            position: { x: -1e-5, y: -10, z: -1 },
            orientation: { x: 0, y: 0, z: 0, w: 1 },
            shape: {
              type: "box",
              offset: { x: 0, y: -8, z: 1 },
              stretch: { x: -1, y: 1, z: 1 },
              settings: {
                isPiece: false,
                size: { x: 8, y: 16, z: 12 }
              },
              textureLayout: {
                back: {
                  offset: { x: 198, y: 32 },
                  mirror: { x: false, y: false },
                  angle: 0
                },
                right: {
                  offset: { x: 186, y: 32 },
                  mirror: { x: false, y: false },
                  angle: 0
                },
                front: {
                  offset: { x: 178, y: 32 },
                  mirror: { x: false, y: false },
                  angle: 0
                },
                left: {
                  offset: { x: 166, y: 32 },
                  mirror: { x: false, y: false },
                  angle: 0
                },
                top: {
                  offset: { x: 198, y: 27 },
                  mirror: { x: false, y: false },
                  angle: 0
                },
                bottom: {
                  offset: { x: 188, y: 18 },
                  mirror: { x: false, y: false },
                  angle: 0
                }
              },
              unwrapMode: "custom",
              visible: true,
              doubleSided: false,
              shadingMode: "standard"
            },
            children: [
              {
                id: "7",
                name: "L-Hand",
                position: { x: 0, y: -8.00001, z: 0 },
                orientation: { x: 0, y: 0, z: 0, w: 1 },
                shape: {
                  type: "box",
                  offset: { x: 0, y: -5, z: 0 },
                  stretch: { x: -1, y: 1, z: 1 },
                  settings: {
                    isPiece: false,
                    size: { x: 10, y: 12, z: 14 }
                  },
                  textureLayout: {
                    back: {
                      offset: { x: 214, y: 48 },
                      mirror: { x: true, y: false },
                      angle: 0
                    },
                    right: {
                      offset: { x: 190, y: 48 },
                      mirror: { x: false, y: false },
                      angle: 0
                    },
                    front: {
                      offset: { x: 180, y: 48 },
                      mirror: { x: false, y: false },
                      angle: 0
                    },
                    left: {
                      offset: { x: 166, y: 48 },
                      mirror: { x: false, y: false },
                      angle: 0
                    },
                    top: {
                      offset: { x: 167, y: 33 },
                      mirror: { x: false, y: false },
                      angle: 0
                    },
                    bottom: {
                      offset: { x: 155, y: 60 },
                      mirror: { x: true, y: true },
                      angle: 270
                    }
                  },
                  unwrapMode: "custom",
                  visible: true,
                  doubleSided: false,
                  shadingMode: "standard"
                },
                children: [
                  {
                    id: "8",
                    name: "L-Attachment",
                    position: { x: 0, y: -1, z: 0 },
                    orientation: { x: 0.70711, y: 0, z: 0, w: 0.70711 },
                    shape: {
                      type: "none",
                      offset: { x: 0, y: 0, z: 0 },
                      stretch: { x: 1, y: 1, z: 1 },
                      settings: {
                        isPiece: false
                      },
                      textureLayout: {},
                      unwrapMode: "custom",
                      visible: true,
                      doubleSided: false,
                      shadingMode: "flat"
                    }
                  }
                ]
              }
            ]
          }
        ]
      },
      {
        id: "9",
        name: "fakescreen",
        position: { x: 0, y: 0, z: 780 },
        orientation: { x: 0, y: 0, z: 0, w: 1 },
        shape: {
          type: "none",
          offset: { x: 0, y: 0, z: 0 },
          stretch: { x: 1, y: 1, z: 1 },
          settings: {
            isPiece: false
          },
          textureLayout: {},
          unwrapMode: "custom",
          visible: true,
          doubleSided: false,
          shadingMode: "flat"
        }
      }
    ],
    format: "character",
    lod: "auto"
  };

  // src/first_person.ts
  function setupFirstPerson() {
    ExperimentalSettings.add(
      "hytale_first_person_fov",
      { type: "number", label: "Hytale First Person FOV", min: 1, max: 160, value: 70, step: 1 }
    );
    ExperimentalSettings.add(
      "hytale_first_person_direction",
      { type: "number", label: "Hytale First Person Direction", value: 64 }
    );
    Blockbench.addCSS(`
        #reset_camera_button {
            position: absolute;
            margin: auto;
            right: 0;
            left: 0;
            bottom: 7px;
            width: fit-content;
            z-index: 2;
        }
        body.hytale-format div.preview.fixed_ratio::after {
            content: "";
            display: block;
            position: absolute;
            width: 5px;
            height: 5px;
            left: 0;
            right: 0;
            top: 0;
            bottom: 0;
            margin: auto;
            border-radius: 50%;
            background-color: var(--color-text);
        }
    `);
    let resetCamera;
    let hytale_first_person_camera = new Action("hytale_first_person_camera", {
      name: "Hytale First Person Camera",
      icon: "video_camera_front",
      condition: { formats: FORMAT_IDS },
      keybind: new Keybind({ key: 96 }),
      click() {
        if (resetCamera) {
          return resetCamera();
        }
        let preview = Preview.selected;
        preview.loadAnglePreset({
          position: [0, 0, 0],
          target: [0, 0, ExperimentalSettings.get("hytale_first_person_direction")],
          fov: ExperimentalSettings.get("hytale_first_person_fov") ?? 70,
          projection: "perspective",
          aspect_ratio: 16 / 9
        });
        preview.controls.enableRotate = false;
        preview.controls.enablePan = false;
        preview.controls.enableZoom = false;
        let reset_camera_button = Interface.createElement("button", { id: "reset_camera_button" }, "Exit View");
        reset_camera_button.addEventListener("click", (event) => resetCamera());
        Interface.preview.append(reset_camera_button);
        resetCamera = () => {
          resetCamera = void 0;
          preview.loadAnglePreset(DefaultCameraPresets[0]);
          preview.controls.enableRotate = true;
          preview.controls.enablePan = true;
          preview.controls.enableZoom = true;
          reset_camera_button.remove();
        };
      }
    });
    track(hytale_first_person_camera);
    MenuBar.menus.view.addAction(hytale_first_person_camera, "#model");
    let original_setLockedAngle = Preview.prototype.setLockedAngle;
    Preview.prototype.setLockedAngle = function(angle) {
      if (resetCamera && angle == void 0) {
        resetCamera();
      }
      return original_setLockedAngle.call(this, angle);
    };
    const player_loader = new ModelLoader("hytale_first_person_character", {
      name: "Hytale First Person Character",
      description: "Default character rig as reference for first person animations",
      show_on_start_screen: false,
      icon: "swords",
      target: "Hytale",
      onStart: async function() {
        Codecs.blockymodel.load(first_person_player_default, { path: "", name: "FirstPersonModel.blockymodel", no_file: true });
      }
    });
  }

  // src/brush_constrain.ts
  function setupBrushConstrain() {
    let anchor = null;
    let axis = null;
    let last = null;
    let stroke_event = null;
    function canConstrain(screen_projection) {
      let tool = Toolbox.selected.id;
      return isHytaleFormat() && Modes.paint && (tool == "brush_tool" || tool == "eraser") && !screen_projection;
    }
    let originalStartPaintTool = Painter.startPaintTool;
    Painter.startPaintTool = function(texture, x, y, uvTag, event, data) {
      let brush = Toolbox.selected.brush;
      let screen_projection = !!data && brush?.screen_space && BarItems.screen_space_brush_projection.value;
      if (!brush || !(event.shiftKey || Pressing.overrides.shift) || !canConstrain(!!screen_projection)) {
        return originalStartPaintTool.call(Painter, texture, x, y, uvTag, event, data);
      }
      let line = brush.line;
      brush.line = false;
      try {
        originalStartPaintTool.call(Painter, texture, x, y, uvTag, event, data);
      } finally {
        if (line === void 0) delete brush.line;
        else brush.line = line;
      }
    };
    let unwatch_preview = UVEditor.vue.$watch("mouse_coords.line_preview", (active) => {
      if (active && canConstrain(false)) UVEditor.vue.mouse_coords.line_preview = false;
    });
    let guide = document.createElement("div");
    guide.id = "hytale_brush_constrain_guide";
    let style = Blockbench.addCSS(`
        #hytale_brush_constrain_guide {
            position: absolute;
            pointer-events: none;
            z-index: 3;
            height: 0;
            margin-top: -1px;
            border-top: 2px dotted var(--color-accent);
            transform-origin: 0 0;
        }
    `);
    function updateGuide(texture, event) {
      let frame = UVEditor.vue.$refs.frame;
      let viewport = UVEditor.vue.$refs.viewport;
      if (!frame || !viewport || UVEditor.vue.texture != texture || !(event.target instanceof Node) || !viewport.contains(event.target)) {
        return hideGuide();
      }
      let rect = frame.getBoundingClientRect();
      let x0 = (Painter.current.x + 0.5) * frame.clientWidth / texture.width;
      let y0 = (Painter.current.y % texture.display_height + 0.5) * frame.clientHeight / texture.display_height;
      let x1 = event.clientX - rect.left - frame.clientLeft;
      let y1 = event.clientY - rect.top - frame.clientTop;
      guide.style.left = x0 + "px";
      guide.style.top = y0 + "px";
      guide.style.width = Math.hypot(x1 - x0, y1 - y0) + "px";
      guide.style.transform = `rotate(${Math.atan2(y1 - y0, x1 - x0)}rad)`;
      if (guide.parentElement != frame) frame.append(guide);
    }
    function hideGuide() {
      guide.remove();
    }
    document.addEventListener("pointerup", hideGuide);
    function moveConstrained(texture, x, y, event, new_face, uv) {
      if (stroke_event != Painter.current.start_event) {
        stroke_event = Painter.current.start_event;
        anchor = axis = last = null;
      }
      let constrain = canConstrain(!!Painter.current.use_screen_projection) && (event.shiftKey || Pressing.overrides.shift);
      if (constrain && anchor && last && new_face) {
        Object.assign(Painter.current, last);
        return true;
      }
      let resume = axis != null && !constrain;
      if (!constrain || new_face) anchor = axis = null;
      if (constrain && !new_face) {
        if (!anchor) anchor = [Painter.current.x, Painter.current.y];
        if (axis == null) {
          let dx = Math.abs(x - anchor[0]);
          let dy = Math.abs(y - anchor[1]);
          if (Math.max(dx, dy) < 2) return true;
          axis = dx >= dy ? 0 : 1;
        }
        if (axis == 0) y = anchor[1];
        else x = anchor[0];
        if (x == Painter.current.x && y == Painter.current.y) return true;
      }
      originalMovePaintTool.call(Painter, texture, x, y, event, new_face || resume, uv);
      let { face, element } = Painter.current;
      last = { x: Painter.current.x, y: Painter.current.y, face, element };
      return constrain && !new_face;
    }
    let originalMovePaintTool = Painter.movePaintTool;
    Painter.movePaintTool = function(texture, x, y, event, new_face, uv) {
      if (moveConstrained(texture, x, y, event, new_face, uv)) updateGuide(texture, event);
      else hideGuide();
    };
    track(style, {
      delete() {
        unwatch_preview();
        document.removeEventListener("pointerup", hideGuide);
        hideGuide();
        Painter.startPaintTool = originalStartPaintTool;
        Painter.movePaintTool = originalMovePaintTool;
      }
    });
  }

  // src/mirror_modeling.ts
  var AXES = [0, 1, 2];
  var NO_AXES = { x: false, y: false, z: false };
  var EPSILON = 0.01;
  var axesOf = (mask) => AXES.filter((axis) => mask & 1 << axis);
  var maskWhere = (mask, test) => axesOf(mask).reduce((m, axis) => test(axis) ? m | 1 << axis : m, 0);
  function subMasks(mask) {
    let list2 = [];
    for (let sub = mask; sub; sub = sub - 1 & mask) list2.push(sub);
    return list2;
  }
  var flipPosition = (vector, mask) => vector.map((v, i) => mask & 1 << i ? -v : v);
  var flipRotation = (rotation, mask) => rotation.map((v, i) => (axesOf(mask).length - (mask >> i & 1)) % 2 ? -v : v);
  var vectorsMatch = (a, b) => a.every((v, i) => Math.epsilon(v, b[i], EPSILON));
  function isParentTreeSymmetrical(node, axis) {
    let parent = node.parent;
    while (parent instanceof Group) {
      let { origin, rotation } = parent;
      if (!Math.epsilon(origin[axis], 0, EPSILON) || AXES.some((a) => a != axis && !Math.epsilon(rotation[a], 0, EPSILON))) return false;
      parent = parent.parent;
    }
    return true;
  }
  var getCenteredMask = (cube, mask) => maskWhere(
    mask,
    (axis) => AXES.every((a) => a == axis || !Math.roundTo(cube.rotation[a], 3)) && Math.epsilon(cube.to[axis], -cube.from[axis], EPSILON) && isParentTreeSymmetrical(cube, axis)
  );
  function findCounterparts(offCenter, find) {
    let counterparts = /* @__PURE__ */ new Map();
    for (let mask of subMasks(offCenter)) {
      let counterpart = find(mask);
      if (counterpart) counterparts.set(mask, counterpart);
    }
    return counterparts;
  }
  function findCounterpartCube(cube, mask) {
    let from = cube.from.map((v, i) => mask & 1 << i ? -cube.to[i] : v);
    let to = cube.to.map((v, i) => mask & 1 << i ? -cube.from[i] : v);
    let rotation = flipRotation(cube.rotation, mask);
    return Cube.all.find((other) => other != cube && vectorsMatch(other.from, from) && vectorsMatch(other.to, to) && vectorsMatch(other.rotation, rotation) && other.getDepth() == cube.getDepth());
  }
  function findCounterpartGroup(group, mask) {
    let origin = flipPosition(group.origin, mask);
    return Group.all.find((other) => other != group && vectorsMatch(other.origin, origin) && other.getDepth() == group.getDepth());
  }
  function getParentMirror(child, mask, aspects) {
    let parent = child.parent;
    if (!(parent instanceof Group)) return "root";
    if (axesOf(mask).every((axis) => isParentTreeSymmetrical(child, axis))) return parent;
    let grandparent = getParentMirror(parent, mask, aspects);
    let origin = flipPosition(parent.origin, mask);
    let rotation = flipRotation(parent.rotation, mask);
    let siblings = grandparent instanceof Group ? grandparent.children : Outliner.root;
    let match = siblings.find((node) => node instanceof Group && vectorsMatch(node.origin, origin) && vectorsMatch(node.rotation, rotation));
    if (match) return match;
    let mirror = new Group(parent);
    for (let axis of axesOf(mask)) flipNameOnAxis(mirror, axis, void 0, void 0);
    mirror.origin.V3_set(origin);
    mirror.rotation.V3_set(rotation);
    mirror.isOpen = parent.isOpen;
    mirror.createUniqueName();
    mirror.addTo(grandparent).init();
    MirrorModeling.insertGroupIntoUndo(mirror, aspects);
    return mirror;
  }
  function updateParentChain(child, counterpart, mask, aspects) {
    let parent = child.parent;
    let mirrorParent = counterpart.parent;
    if (parent == mirrorParent || !(parent instanceof Group) || !(mirrorParent instanceof Group)) return;
    let before = mirrorParent.getSaveCopy();
    mirrorParent.origin.V3_set(flipPosition(parent.origin, mask));
    mirrorParent.rotation.V3_set(flipRotation(parent.rotation, mask));
    MirrorModeling.insertGroupIntoUndo(mirrorParent, aspects, before);
    updateParentChain(parent, mirrorParent, mask, aspects);
  }
  function updateCounterpart(original, mask, existing, aspects) {
    let before = existing?.getUndoCopy(aspects);
    let counterpart = existing ?? new Cube(original).addTo(getParentMirror(original, mask, aspects)).init();
    existing?.extend(original);
    for (let axis of axesOf(mask)) counterpart.flip(axis, 0);
    if (existing) {
      existing.extend({ name: before.name });
      if (!BarItems.mirror_modeling.tool_config.options.mirror_uv) MirrorModeling.element_types.cube.maintainUV?.(existing, before);
      updateParentChain(original, existing, mask, aspects);
    }
    MirrorModeling.insertElementIntoUndo(counterpart, aspects, before);
    counterpart.preview_controller.updateAll(counterpart);
  }
  function setupMirrorModeling() {
    let toggle = BarItems.mirror_modeling;
    let config = toggle.tool_config;
    let originalForm = config.form_config;
    let originalOnFormChange = config.onFormChange;
    let { enabled: _, ...otherFields } = originalForm;
    config.form_config = {
      enabled: { type: "checkbox", label: "menu.mirror_painting.enabled", condition: () => !isHytaleFormat() },
      axis: {
        type: "inline_multi_select",
        label: "Axis",
        description: "Mirror edits across every selected axis. Selecting any axis turns mirror modeling on.",
        options: { x: "X", y: "Y", z: "Z" },
        value: { ...NO_AXES },
        condition: () => isHytaleFormat()
      },
      ...otherFields
    };
    config.options.axis = { ...NO_AXES };
    config.delete();
    let lastAxes = { x: true, y: false, z: false };
    const getAxes = () => config.options.axis;
    const anyAxis = (axes) => Object.values(axes).some(Boolean);
    config.onFormChange = (result) => {
      if (isHytaleFormat()) {
        let axes = config.options.axis = result.axis;
        if (anyAxis(axes)) lastAxes = { ...axes };
        result.enabled = anyAxis(axes);
        config.form?.setValues({ enabled: result.enabled }, false);
      }
      originalOnFormChange?.call(config, result);
    };
    function syncAxes() {
      if (!isHytaleFormat() || toggle.value == anyAxis(getAxes())) return;
      config.changeOptions({ axis: toggle.value ? { ...lastAxes } : { ...NO_AXES } });
    }
    syncAxes();
    function getActiveMask() {
      let axes = anyAxis(getAxes()) ? getAxes() : lastAxes;
      return maskWhere(7, (axis) => axes["xyz"[axis]]);
    }
    let cubeCache = /* @__PURE__ */ new Map();
    let groupCache = /* @__PURE__ */ new Map();
    function onInitEdit({ aspects }) {
      let mask = getActiveMask();
      let editSide = AXES.map((axis) => Math.sign(Transformer.position.getComponent(axis)) || 1);
      cubeCache.clear();
      groupCache.clear();
      if (aspects.elements && aspects.mirror_modeling != false) {
        MirrorModeling.outliner_snapshot = aspects.outliner ? null : Outliner.toJSON();
        for (const cube of aspects.elements) {
          if (!(cube instanceof Cube) || !cube.allow_mirror_modeling) continue;
          let offCenter = mask & ~getCenteredMask(cube, mask);
          let center = cube.getWorldCenter();
          cubeCache.set(cube, {
            // How many of the mirror axes the cube sits on the edited side of
            rank: axesOf(offCenter).filter((axis) => Math.sign(center.getComponent(axis)) == editSide[axis]).length,
            counterparts: findCounterparts(offCenter, (sub) => findCounterpartCube(cube, sub))
          });
        }
      }
      for (const group of aspects.groups ?? (aspects.group ? [aspects.group] : [])) {
        let offCenter = maskWhere(mask, (axis) => !Math.epsilon(group.origin[axis], 0, EPSILON));
        groupCache.set(group, findCounterparts(offCenter, (sub) => findCounterpartGroup(group, sub)));
      }
    }
    function onFinishEdit({ aspects }) {
      let mask = getActiveMask();
      if (aspects.elements && aspects.mirror_modeling != false) {
        aspects.elements = aspects.elements.slice();
        for (const cube of aspects.elements.slice()) {
          if (!(cube instanceof Cube) || !cube.allow_mirror_modeling || cube.locked) continue;
          const cached2 = cubeCache.get(cube);
          if (cached2 && [...cached2.counterparts.values()].some((other) => (cubeCache.get(other)?.rank ?? -1) > cached2.rank)) continue;
          let offCenter = mask & ~getCenteredMask(cube, mask);
          for (let sub of subMasks(mask)) {
            let existing = cached2?.counterparts.get(sub);
            if (existing && !Outliner.elements.includes(existing)) existing = void 0;
            if (!(sub & ~offCenter)) {
              updateCounterpart(cube, sub, existing, aspects);
            } else if (existing) {
              MirrorModeling.insertElementIntoUndo(existing, aspects, existing.getUndoCopy());
              Undo.current_save.outliner ??= MirrorModeling.outliner_snapshot;
              aspects.outliner = true;
              existing.remove();
              aspects.elements.remove(existing);
            }
          }
        }
      }
      for (let [group, counterparts] of groupCache) {
        for (let [sub, counterpart] of counterparts) {
          if (!Group.all.includes(counterpart)) continue;
          let before = counterpart.getChildlessCopy();
          before.uuid = counterpart.uuid;
          counterpart.origin.V3_set(flipPosition(group.origin, sub));
          counterpart.rotation.V3_set(flipRotation(group.rotation, sub));
          MirrorModeling.insertGroupIntoUndo(counterpart, aspects, before);
        }
      }
      if (aspects.group || aspects.groups || aspects.outliner) Canvas.updateAllBones();
    }
    let events = Blockbench.events;
    let hidden = false;
    function restoreToggle() {
      if (hidden) toggle.value = true;
      hidden = false;
    }
    function runFirst(name, listener) {
      let wrapped = (arg) => {
        if (!isHytaleFormat() || !toggle.value) return;
        hidden = true;
        toggle.value = false;
        queueMicrotask(restoreToggle);
        listener(arg);
      };
      (events[name] ??= []).unshift(wrapped);
      let restore = Blockbench.on(name, restoreToggle);
      return {
        delete() {
          events[name].remove(wrapped);
          restore.delete();
        }
      };
    }
    track(
      runFirst("init_edit", onInitEdit),
      runFirst("finish_edit", onFinishEdit),
      toggle.on("change", syncAxes),
      Blockbench.on("select_project", syncAxes),
      {
        delete() {
          restoreToggle();
          config.form_config = originalForm;
          config.onFormChange = originalOnFormChange;
          delete config.options.axis;
          config.delete();
        }
      }
    );
  }

  // src/uv_drag_view.ts
  function setupUVDragView() {
    let vue = UVEditor.vue;
    let originalDrag = vue.drag;
    let originalUpdateView = Canvas.updateView;
    let refreshPending = false;
    vue.drag = function(options) {
      let onDrag = options.onDrag;
      if (onDrag && isHytaleFormat()) {
        options.onDrag = function(...args) {
          let result = onDrag.apply(this, args);
          refreshPending = true;
          return result;
        };
      }
      return originalDrag.call(this, options);
    };
    let updateView = function(options) {
      if (refreshPending) {
        refreshPending = false;
        let aspects = options.element_aspects;
        let uvOnly = aspects && Object.keys(aspects).length == 1 && aspects.uv;
        if (uvOnly && options.elements === Outliner.elements) {
          options = { ...options, elements: UVEditor.getMappableElements() };
        }
      }
      return originalUpdateView.call(this, options);
    };
    Object.assign(Canvas, { updateView });
    track({
      delete() {
        vue.drag = originalDrag;
        Object.assign(Canvas, { updateView: originalUpdateView });
      }
    });
  }

  // src/ingame_rendering/shading.ts
  var SHADING_MODE_IDS = {
    standard: 0,
    flat: 1,
    fullbright: 2,
    reflective: 3
  };
  var PASS_COLOR = 0;
  var PASS_GBUFFER = 1;
  var AO_EXPONENT = `
const vec3 BRIGHTNESS_COEFFICIENTS = vec3(0.299, 0.587, 0.114);
const float SUN_OCCLUSION = 1.0;
float aoBrightness(vec3 albedo) {
	return min(0.5, dot(BRIGHTNESS_COEFFICIENTS, albedo));
}
float aoExponent(float brightness) {
	return (2.5 - SUN_OCCLUSION) * (1.0 - brightness);
}`;
  var VERTEX_SHADER = `
attribute float highlight;
#include <common>
#include <clipping_planes_pars_vertex>

centroid varying vec2 vUv;
varying vec3 vPositionWS;
varying float lift;

void main() {
	if (highlight == 2.0) {
		lift = 0.22;
	} else if (highlight == 1.0) {
		lift = 0.1;
	} else {
		lift = 0.0;
	}
	vUv = uv;
	vPositionWS = (modelMatrix * vec4(position, 1.0)).xyz;
	vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
	#include <clipping_planes_vertex>
	gl_Position = projectionMatrix * mvPosition;
}`;
  var FRAGMENT_SHADER = `
#include <common>
#include <clipping_planes_pars_fragment>
${AO_EXPONENT}

uniform sampler2D map;
uniform vec3 uStaticLight;
uniform int uPass;

// GLSL 3 outputs, so the geometry pass writes both targets at once; the canvas takes only the first
layout(location = 0) out highp vec4 pc_fragColor;
layout(location = 1) out highp vec4 outLit;
#define gl_FragColor pc_fragColor

centroid varying vec2 vUv;
varying vec3 vPositionWS;
varying float lift;

void main() {
	vec4 color = texture2D(map, vUv);
	if (color.a == 0.0) discard;

	// Same face normal as the game: from screen-space derivatives, so back faces shade as seen
	vec3 normalWS = normalize(cross(dFdx(vPositionWS), dFdy(vPositionWS)));

	vec3 light;
#if SHADING_MODE == 1
	light = uStaticLight;
#elif SHADING_MODE == 2
	light = vec3(1.0);
#else
	float lightExpositionVertical = 0.4 * clamp(normalWS.y, 0.0, 1.0);
	float lightExpositionHorizontal = 0.2 * abs(normalWS.z);
	light = uStaticLight * (0.6 + max(lightExpositionVertical, lightExpositionHorizontal));
#endif
	vec3 lit = color.rgb * light;

	if (uPass == ${PASS_GBUFFER}) {
		// View-space normal, its length carrying what SSAO needs: 2 for no SSAO (fullbright), else 1 + brightness
		vec3 normalVS = normalize(mat3(viewMatrix) * normalWS);
	#if SHADING_MODE == 2
		gl_FragColor = vec4(normalVS * 2.0, 1.0);
	#else
		gl_FragColor = vec4(normalVS * (1.0 + aoBrightness(color.rgb)), 1.0);
	#endif
		outLit = vec4(lit, 1.0);
	} else {
		gl_FragColor = vec4(lift + lit, color.a);

		// Blockbench's hover and selection highlight
		if (lift > 0.2) {
			gl_FragColor.r = gl_FragColor.r * 0.6;
			gl_FragColor.g = gl_FragColor.g * 0.7;
		}
	}
	#include <clipping_planes_fragment>
}`;

  // src/ingame_rendering/passes.ts
  var IN_GAME_LAYER = 20;
  var QUAD_VERTEX = `
varying vec2 vUv;
void main() {
	vUv = uv;
	gl_Position = vec4(position.xy, 0.0, 1.0);
}`;
  var FullscreenQuad = class {
    scene = new THREE.Scene();
    camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    materials = [];
    constructor() {
      this.mesh.frustumCulled = false;
      this.scene.add(this.mesh);
    }
    material(fragmentShader, uniforms, defines = {}) {
      let material = new THREE.ShaderMaterial({
        uniforms,
        defines,
        vertexShader: QUAD_VERTEX,
        fragmentShader,
        depthTest: false,
        depthWrite: false
      });
      this.materials.push(material);
      return material;
    }
    draw(renderer, material, target) {
      this.mesh.material = material;
      renderer.setRenderTarget(target);
      renderer.render(this.scene, this.camera);
    }
    dispose() {
      this.mesh.geometry.dispose();
      this.materials.forEach((material) => material.dispose());
    }
  };
  function withRendererState(renderer, run) {
    let target = renderer.getRenderTarget();
    let clear_color = renderer.getClearColor(new THREE.Color());
    let clear_alpha = renderer.getClearAlpha();
    let auto_clear = renderer.autoClear;
    try {
      renderer.autoClear = false;
      return run(target);
    } finally {
      renderer.setRenderTarget(target);
      renderer.setClearColor(clear_color, clear_alpha);
      renderer.autoClear = auto_clear;
    }
  }
  function renderInGameLayer(renderer, scene2, camera, target) {
    let layers = camera.layers.mask;
    let background = scene2.background;
    let auto_update = scene2.autoUpdate;
    try {
      renderer.setRenderTarget(target);
      renderer.setClearColor(0, 0);
      renderer.clear(true, true, false);
      camera.layers.set(IN_GAME_LAYER);
      scene2.background = null;
      scene2.autoUpdate = false;
      renderer.render(scene2, camera);
    } finally {
      camera.layers.mask = layers;
      scene2.background = background;
      scene2.autoUpdate = auto_update;
    }
  }

  // src/ingame_rendering/bloom.ts
  var LEVEL_INTENSITIES = [1, 2, 3, 4, 5];
  var GLOBAL_INTENSITY = 0.3;
  var REFERENCE_HALF_HEIGHT = 540;
  var REFERENCE_LEVEL_COUNT = 5;
  var MAX_LEVELS = 10;
  var SELECT_FRAGMENT = `
${AO_EXPONENT}
uniform sampler2D tNormal;
uniform sampler2D tLit;
uniform sampler2D tAO;
uniform vec2 uPixelSize;
varying vec2 vUv;

vec3 select(vec2 uv) {
	vec4 normal = texture2D(tNormal, uv);
	if (normal.a < 0.5) return vec3(0.0);
	vec3 lit = texture2D(tLit, uv).rgb;
	float meta = length(normal.rgb);
	vec3 selected;
	if (meta > 1.75) {
		selected = pow(lit, vec3(8.0)) + pow(lit, vec3(5.0)) * 0.04;
	} else {
		lit *= pow(texture2D(tAO, uv).r, aoExponent(meta - 1.0));
		selected = pow(lit, vec3(5.0)) * 0.04;
	}
	return clamp(selected, 0.0, 1.0);
}

void main() {
	vec3 color = select(vUv + vec2(-0.5, -0.5) * uPixelSize)
		+ select(vUv + vec2(0.5, -0.5) * uPixelSize)
		+ select(vUv + vec2(-0.5, 0.5) * uPixelSize)
		+ select(vUv + vec2(0.5, 0.5) * uPixelSize);
	gl_FragColor = vec4(color * 0.25, 1.0);
}`;
  var DOWNSAMPLE_FRAGMENT = `
uniform sampler2D tSource;
uniform vec2 uPixelSize;
varying vec2 vUv;
void main() {
	vec3 color = texture2D(tSource, vUv + vec2(-0.5, -0.5) * uPixelSize).rgb
		+ texture2D(tSource, vUv + vec2(0.5, -0.5) * uPixelSize).rgb
		+ texture2D(tSource, vUv + vec2(-0.5, 0.5) * uPixelSize).rgb
		+ texture2D(tSource, vUv + vec2(0.5, 0.5) * uPixelSize).rgb;
	gl_FragColor = vec4(color * 0.25, 1.0);
}`;
  var UPSAMPLE_FRAGMENT = `
uniform sampler2D tColor;
uniform sampler2D tLowRes;
uniform vec2 uPixelSize;
uniform float uScale;
uniform vec2 uIntensity;
varying vec2 vUv;
void main() {
	vec3 color = vec3(0.0);
	for (int i = -1; i <= 1; i++) {
		for (int j = -1; j <= 1; j++) {
			float weight = (2.0 - abs(float(i))) * (2.0 - abs(float(j))) * 0.0625;
			color += texture2D(tLowRes, vUv + uScale * uPixelSize * vec2(float(i), float(j))).rgb * weight;
		}
	}
	gl_FragColor = vec4(color * uIntensity.x + texture2D(tColor, vUv).rgb * uIntensity.y, 1.0);
}`;
  var COMPOSITE_FRAGMENT = `
uniform sampler2D tBloom;
uniform float uIntensity;
varying vec2 vUv;
void main() {
	gl_FragColor = vec4((1.0 - exp(-texture2D(tBloom, vUv).rgb)) * uIntensity, 1.0);
}`;
  var ADD_FRAGMENT = `
uniform sampler2D tBloom;
varying vec2 vUv;
void main() {
	gl_FragColor = vec4(texture2D(tBloom, vUv).rgb, 0.0);
}`;
  function getLevelWeight(level, level_count) {
    let index = level + LEVEL_INTENSITIES.length - level_count;
    if (index < 0) return 0;
    if (level > 0) return LEVEL_INTENSITIES[index];
    let weight = 0;
    for (let i = 0; i <= index; i++) weight += LEVEL_INTENSITIES[i];
    return weight;
  }
  var GameBloom = class {
    targets = /* @__PURE__ */ new Map();
    quad = new FullscreenQuad();
    select = this.quad.material(SELECT_FRAGMENT, {
      tNormal: { value: null },
      tLit: { value: null },
      tAO: { value: null },
      uPixelSize: { value: new THREE.Vector2() }
    });
    downsample = this.quad.material(DOWNSAMPLE_FRAGMENT, { tSource: { value: null }, uPixelSize: { value: new THREE.Vector2() } });
    upsample = this.quad.material(UPSAMPLE_FRAGMENT, {
      tColor: { value: null },
      tLowRes: { value: null },
      uPixelSize: { value: new THREE.Vector2() },
      uScale: { value: 1 },
      uIntensity: { value: new THREE.Vector2() }
    });
    composite = this.quad.material(COMPOSITE_FRAGMENT, { tBloom: { value: null }, uIntensity: { value: GLOBAL_INTENSITY } });
    add = this.quad.material(ADD_FRAGMENT, { tBloom: { value: null } });
    constructor() {
      Object.assign(this.add, {
        blending: THREE.CustomBlending,
        blendEquation: THREE.AddEquation,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneFactor,
        blendSrcAlpha: THREE.ZeroFactor,
        blendDstAlpha: THREE.OneFactor,
        transparent: true
      });
    }
    getTargets(renderer) {
      let size = renderer.getDrawingBufferSize(new THREE.Vector2());
      let targets = this.targets.get(renderer);
      if (targets && targets.width == size.x && targets.height == size.y) return targets;
      if (targets) this.disposeTargets(targets);
      let type = renderer.capabilities.isWebGL2 ? THREE.HalfFloatType : THREE.UnsignedByteType;
      let create = (width, height) => new THREE.WebGLRenderTarget(Math.max(1, width), Math.max(1, height), {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        type,
        depthBuffer: false,
        stencilBuffer: false
      });
      let half_height = Math.max(1, size.y >> 1);
      let levels = Math.log2(half_height / REFERENCE_HALF_HEIGHT) + REFERENCE_LEVEL_COUNT + 0.5;
      let level_count = Math.min(Math.max(Math.floor(levels), 2), MAX_LEVELS);
      targets = {
        width: size.x,
        height: size.y,
        level_count,
        tent_scale: 0.5 + levels - Math.floor(levels),
        blur_x: [],
        blur_y: []
      };
      for (let level = 0; level < level_count; level++) {
        targets.blur_x.push(create(size.x >> level + 1, size.y >> level + 1));
        if (level < level_count - 1) targets.blur_y.push(create(size.x >> level + 1, size.y >> level + 1));
      }
      this.targets.set(renderer, targets);
      return targets;
    }
    /** Adds the game's bloom of the in-game cubes on top of what the renderer last drew to its canvas */
    render(renderer, gbuffer, ao) {
      let t = this.getTargets(renderer);
      withRendererState(renderer, (canvas_target) => {
        let select = this.select.uniforms;
        select.tNormal.value = gbuffer.normal;
        select.tLit.value = gbuffer.lit;
        select.tAO.value = ao;
        select.uPixelSize.value.set(1 / gbuffer.width, 1 / gbuffer.height);
        this.quad.draw(renderer, this.select, t.blur_x[0]);
        let source = t.blur_x[0];
        for (let level = 1; level < t.level_count; level++) {
          this.downsample.uniforms.tSource.value = source.texture;
          this.downsample.uniforms.uPixelSize.value.set(1 / source.width, 1 / source.height);
          this.quad.draw(renderer, this.downsample, t.blur_x[level]);
          source = t.blur_x[level];
        }
        let low_res = t.blur_x[t.level_count - 1];
        for (let level = t.level_count - 2; level >= 0; level--) {
          let uniforms = this.upsample.uniforms;
          uniforms.tColor.value = t.blur_x[level].texture;
          uniforms.tLowRes.value = low_res.texture;
          uniforms.uPixelSize.value.set(1 / low_res.width, 1 / low_res.height);
          uniforms.uScale.value = t.tent_scale;
          uniforms.uIntensity.value.set(
            level == t.level_count - 2 ? getLevelWeight(level + 1, t.level_count) : 1,
            getLevelWeight(level, t.level_count)
          );
          this.quad.draw(renderer, this.upsample, t.blur_y[level]);
          low_res = t.blur_y[level];
        }
        this.composite.uniforms.tBloom.value = t.blur_y[0].texture;
        this.quad.draw(renderer, this.composite, t.blur_x[0]);
        this.add.uniforms.tBloom.value = t.blur_x[0].texture;
        this.quad.draw(renderer, this.add, canvas_target);
      });
    }
    disposeTargets(targets) {
      targets.blur_x.forEach((target) => target.dispose());
      targets.blur_y.forEach((target) => target.dispose());
    }
    dispose() {
      this.targets.forEach((targets) => this.disposeTargets(targets));
      this.targets.clear();
      this.quad.dispose();
    }
  };

  // src/ingame_rendering/gbuffer.ts
  var GameGBuffer = class {
    constructor(pass) {
      this.pass = pass;
    }
    buffers = /* @__PURE__ */ new Map();
    getBuffer(renderer) {
      let size = renderer.getDrawingBufferSize(new THREE.Vector2());
      let buffer = this.buffers.get(renderer);
      if (buffer && buffer.width == size.x && buffer.height == size.y) return buffer;
      if (buffer) this.disposeBuffer(buffer);
      let target = new THREE.WebGLMultipleRenderTargets(size.x, size.y, 2);
      for (let texture of target.texture) {
        texture.type = THREE.HalfFloatType;
        texture.format = THREE.RGBAFormat;
        texture.minFilter = THREE.NearestFilter;
        texture.magFilter = THREE.NearestFilter;
        texture.generateMipmaps = false;
      }
      Object.assign(target.texture, { encoding: renderer.outputEncoding });
      let depth = new THREE.DepthTexture(size.x, size.y, THREE.UnsignedIntType);
      target.depthTexture = depth;
      buffer = { width: size.x, height: size.y, target, normal: target.texture[0], lit: target.texture[1], depth };
      this.buffers.set(renderer, buffer);
      return buffer;
    }
    render(renderer, scene2, camera) {
      let buffer = this.getBuffer(renderer);
      withRendererState(renderer, () => {
        this.pass.value = PASS_GBUFFER;
        try {
          renderInGameLayer(renderer, scene2, camera, buffer.target);
        } finally {
          this.pass.value = PASS_COLOR;
        }
      });
      return buffer;
    }
    disposeBuffer(buffer) {
      buffer.depth.dispose();
      buffer.target.texture.forEach((texture) => texture.dispose());
      buffer.target.dispose();
    }
    dispose() {
      this.buffers.forEach((buffer) => this.disposeBuffer(buffer));
      this.buffers.clear();
    }
  };

  // src/ingame_rendering/ssao.ts
  var SAMPLES_COUNT = 12;
  var GOLDEN_ANGLE = 2.4;
  var RADIUS = 0.75;
  var RADIUS_PROJECTED_SCALE = 500 / 1920;
  var GAME_FOV = 75;
  var GROUND_EXTENT = 128;
  var DEPTH_PACKING = `
vec2 packLinearDepth(float key) {
	float temp = floor(key * 256.0);
	return vec2(temp * (1.0 / 256.0), key * 256.0 - temp);
}
float unpackLinearDepth(vec2 p) {
	return p.x * (256.0 / 257.0) + p.y * (1.0 / 257.0);
}`;
  var VIEW_DEPTH = `
#include <packing>

uniform sampler2D tDepth;
uniform vec4 uProjInfo;
uniform bool uOrtho;
uniform float uCameraNear;
uniform float uCameraFar;
uniform float uUnitScale;
// The ground plane in view space, and view space to world, both in game units
uniform vec4 uGroundPlane;
uniform mat4 uViewToWorld;

const float FAR_CLIP = 1024.0;
const float GROUND_EXTENT = ${GROUND_EXTENT.toFixed(1)};

vec3 positionFromLinearDepth(vec2 uv, float depth) {
	if (uOrtho) return vec3(uv * uProjInfo.xy + uProjInfo.zw, depth);
	return vec3((uv * uProjInfo.xy + uProjInfo.zw) * depth, depth);
}

// The far plane where no cube was drawn
float cubeDepth(vec2 uv) {
	float depth = texture2D(tDepth, uv).r;
	if (depth >= 1.0) return -FAR_CLIP;
	float viewZ = uOrtho ? orthographicDepthToViewZ(depth, uCameraNear, uCameraFar) : perspectiveDepthToViewZ(depth, uCameraNear, uCameraFar);
	return max(viewZ * uUnitScale, -FAR_CLIP);
}

// Where the ground shows its upper side, within its extent and the near plane; the far plane elsewhere
float groundDepth(vec2 uv) {
	vec3 n = uGroundPlane.xyz;
	vec2 k = uv * uProjInfo.xy + uProjInfo.zw;
	float depth;
	if (uOrtho) {
		if (n.z <= 0.0) return -FAR_CLIP;
		depth = -(uGroundPlane.w + dot(n.xy, k)) / n.z;
	} else {
		float denominator = dot(n.xy, k) + n.z;
		if (uGroundPlane.w <= 0.0 || denominator <= 0.0) return -FAR_CLIP;
		depth = -uGroundPlane.w / denominator;
		if (depth > -uCameraNear * uUnitScale) return -FAR_CLIP;
	}
	vec3 world = (uViewToWorld * vec4(positionFromLinearDepth(uv, depth), 1.0)).xyz;
	if (abs(world.x) > GROUND_EXTENT || abs(world.z) > GROUND_EXTENT) return -FAR_CLIP;
	return max(depth, -FAR_CLIP);
}`;
  var LINEAR_Z_FRAGMENT = `
${VIEW_DEPTH}
varying vec2 vUv;
void main() {
	gl_FragColor = vec4(max(cubeDepth(vUv), groundDepth(vUv)), 0.0, 0.0, 1.0);
}`;
  var SSAO_FRAGMENT = `
${VIEW_DEPTH}
${DEPTH_PACKING}

uniform sampler2D tLinearZ;
uniform sampler2D tNormal;
uniform sampler2D tHistory;
uniform vec2 uViewportSize;
uniform mat4 uReproject;
uniform float uTemporalSampleOffset;
uniform vec2 uSamplesData[SAMPLES_COUNT];
uniform float uRadiusProjected;
varying vec2 vUv;

const float BIAS_NEAR = 0.075;
const float BIAS_FAR = 0.25;
const float SSAO_FAR_Z = 90.0;
const float OCCLUSION_MAX = 0.3;
const float OCCLUSION_STRENGTH = 3.0;
const float RADIUS2 = RADIUS * RADIUS;
const float TWO_PI = 2.0 * 3.1415;

float linearDepth(vec2 uv) {
	return texture2D(tLinearZ, uv).r;
}

float interleavedGradientNoise(vec2 position) {
	const vec3 magic = vec3(0.06711056, 4.0 * 0.00583715, 52.9829189);
	return fract(magic.z * fract(dot(position, magic.xy)));
}

float sampleAO(vec3 positionVS, vec3 normalVS, float ssDiskRadius, vec2 sampleData, float noise, float bias) {
	float radiusFactor = sampleData.x;
	float angle = sampleData.y + TWO_PI * noise;
	vec2 unitOffset = vec2(radiusFactor * cos(angle), radiusFactor * sin(angle));
	// Samples taken vertically are slightly more important
	unitOffset.x *= 0.75;
	vec2 screenUV = radiusFactor * ssDiskRadius * unitOffset / uViewportSize + vUv;
	vec3 v = positionFromLinearDepth(screenUV, linearDepth(screenUV)) - positionVS;
	float vv = dot(v, v);
	float vn = dot(v, normalVS);
	return 4.0 * max(1.0 - vv / RADIUS2, 0.0) * max(vn - bias, 0.0);
}

// Blends in last frame's blurred AO where the same surface was, so the result settles over a few frames
float temporalFiltering(float ao, vec3 positionVS, float linear01Depth) {
	vec4 projected = uReproject * vec4(positionVS, 1.0);
	vec2 previousUV = projected.xy / projected.w * 0.5 + 0.5;
	vec4 cached = texture2D(tHistory, previousUV);
	float depthVariation = unpackLinearDepth(cached.gb) / linear01Depth;
	float depthSimilarity = clamp(pow(depthVariation, 4.0) - 0.1, 0.0, 1.0);
	float velocity = length(previousUV - vUv) * 250.0;
	float velocitySimilarity = clamp(1.0 / velocity, 0.0, 1.0);
	return mix(ao, cached.r, 0.95 * depthSimilarity * velocitySimilarity);
}

void main() {
	float ao = 1.0;
	float depth = linearDepth(vUv);
	float linear01Depth = -depth / FAR_CLIP;
	vec3 positionVS = positionFromLinearDepth(vUv, depth);
	float ssaoDistanceScale = length(positionVS) / SSAO_FAR_Z;
	// A cube in front of the ground; elsewhere the ground's AO, which only bloom and the blur see
	bool onCube = texture2D(tNormal, vUv).a > 0.5 && cubeDepth(vUv) > groundDepth(vUv);
	if (ssaoDistanceScale < 1.0) {
		vec3 normalVS = onCube ? normalize(texture2D(tNormal, vUv).rgb) : uGroundPlane.xyz;
		float ssDiskRadius = uOrtho ? uRadiusProjected : uRadiusProjected / max(-positionVS.z, 0.1);
		float bias = mix(BIAS_NEAR, BIAS_FAR, ssaoDistanceScale);
		float noise = interleavedGradientNoise(gl_FragCoord.xy) + uTemporalSampleOffset;
		float occlusion = 0.0;
		for (int i = 0; i < SAMPLES_COUNT; i++) {
			occlusion += sampleAO(positionVS, normalVS, ssDiskRadius, uSamplesData[i], noise, bias);
		}
		occlusion /= float(SAMPLES_COUNT);
		ao = 1.0 - clamp(OCCLUSION_STRENGTH * occlusion, 0.0, OCCLUSION_MAX);
		// Faded out near the camera and with distance
		ao = mix(ao, 1.0, 1.0 - clamp(-0.3 * positionVS.z, 0.0, 1.0));
		ao = mix(ao, 1.0, clamp(ssaoDistanceScale, 0.0, 1.0));
		ao = temporalFiltering(ao, positionVS, linear01Depth);
	}
	// Averages each 2x2 quad, respecting depth edges
	if (abs(dFdx(positionVS.z)) < 0.2) ao -= dFdx(ao) * (mod(floor(gl_FragCoord.x), 2.0) - 0.5);
	if (abs(dFdy(positionVS.z)) < 0.2) ao -= dFdy(ao) * (mod(floor(gl_FragCoord.y), 2.0) - 0.5);
	gl_FragColor = vec4(ao, packLinearDepth(linear01Depth), onCube ? 1.0 : 0.0);
}`;
  var BLUR_FRAGMENT = `
${DEPTH_PACKING}

uniform sampler2D tSource;
uniform vec2 uPixelSize;
uniform vec2 uDirection;
varying vec2 vUv;

void addTaps(float offset, float weight, float linear01Depth, float scale, inout float ao, inout float totalWeight) {
	vec4 a = texture2D(tSource, vUv + uDirection * offset * uPixelSize * scale);
	vec4 b = texture2D(tSource, vUv - uDirection * offset * uPixelSize * scale);
	float weightA = 1.0 / (0.00001 + abs(unpackLinearDepth(a.gb) - linear01Depth));
	float weightB = 1.0 / (0.00001 + abs(unpackLinearDepth(b.gb) - linear01Depth));
	totalWeight += weight * (weightA + weightB);
	ao += (a.r * weightA + b.r * weightB) * weight;
}

void main() {
	vec4 texel = texture2D(tSource, vUv);
	float linear01Depth = unpackLinearDepth(texel.gb);
	if (linear01Depth < 1.0) {
		float scale = clamp(0.01 / linear01Depth, 0.1, 1.0);
		float totalWeight = 923.99;
		float ao = texel.r * 923.99;
		addTaps(1.0, 792.0, linear01Depth, scale, ao, totalWeight);
		addTaps(2.0, 494.99, linear01Depth, scale, ao, totalWeight);
		addTaps(3.0, 220.0, linear01Depth, scale, ao, totalWeight);
		addTaps(4.0, 65.99, linear01Depth, scale, ao, totalWeight);
		texel.r = ao / totalWeight;
	}
	gl_FragColor = texel;
}`;
  var APPLY_FRAGMENT = `
${AO_EXPONENT}
uniform sampler2D tNormal;
uniform sampler2D tAO;
varying vec2 vUv;

void main() {
	vec4 normal = texture2D(tNormal, vUv);
	vec4 ao = texture2D(tAO, vUv);
	float meta = length(normal.rgb);
	float factor = 1.0;
	if (ao.a > 0.5 && meta < 1.75) {
		factor = pow(ao.r, aoExponent(meta - 1.0));
	}
	gl_FragColor = vec4(vec3(factor), 1.0);
}`;
  var GameSSAO = class {
    targets = /* @__PURE__ */ new Map();
    quad = new FullscreenQuad();
    // Shared by the passes that read the view depth
    view_depth = {
      tDepth: { value: null },
      uProjInfo: { value: new THREE.Vector4() },
      uOrtho: { value: false },
      uCameraNear: { value: 1 },
      uCameraFar: { value: 1 },
      uUnitScale: { value: 1 },
      uGroundPlane: { value: new THREE.Vector4() },
      uViewToWorld: { value: new THREE.Matrix4() }
    };
    linear_z = this.quad.material(LINEAR_Z_FRAGMENT, this.view_depth);
    ssao = this.quad.material(SSAO_FRAGMENT, {
      ...this.view_depth,
      tLinearZ: { value: null },
      tNormal: { value: null },
      tHistory: { value: null },
      uViewportSize: { value: new THREE.Vector2() },
      uReproject: { value: new THREE.Matrix4() },
      uTemporalSampleOffset: { value: 0 },
      uRadiusProjected: { value: 1 },
      uSamplesData: { value: Array.from({ length: SAMPLES_COUNT }, (_, i) => new THREE.Vector2(
        Math.sqrt(i + 0.5) / Math.sqrt(SAMPLES_COUNT),
        i * GOLDEN_ANGLE
      )) }
    }, { SAMPLES_COUNT, RADIUS });
    blur = this.quad.material(BLUR_FRAGMENT, {
      tSource: { value: null },
      uPixelSize: { value: new THREE.Vector2() },
      uDirection: { value: new THREE.Vector2() }
    });
    apply = this.quad.material(APPLY_FRAGMENT, { tNormal: { value: null }, tAO: { value: null } });
    // Stands in for the AO when it is switched off
    no_occlusion = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
    constructor() {
      this.ssao.extensions.derivatives = true;
      this.no_occlusion.needsUpdate = true;
      Object.assign(this.apply, {
        blending: THREE.CustomBlending,
        blendEquation: THREE.AddEquation,
        blendSrc: THREE.DstColorFactor,
        blendDst: THREE.ZeroFactor,
        blendSrcAlpha: THREE.ZeroFactor,
        blendDstAlpha: THREE.OneFactor,
        transparent: true
      });
    }
    getTargets(renderer) {
      let size = renderer.getDrawingBufferSize(new THREE.Vector2());
      let targets = this.targets.get(renderer);
      if (targets && targets.width == size.x && targets.height == size.y) return targets;
      if (targets) this.disposeTargets(targets);
      let create = () => new THREE.WebGLRenderTarget(size.x, size.y, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        type: THREE.UnsignedByteType,
        depthBuffer: false,
        stencilBuffer: false
      });
      targets = {
        width: size.x,
        height: size.y,
        linear_z: new THREE.WebGLRenderTarget(size.x, size.y, {
          minFilter: THREE.NearestFilter,
          magFilter: THREE.NearestFilter,
          format: THREE.RedFormat,
          type: THREE.HalfFloatType,
          depthBuffer: false,
          stencilBuffer: false
        }),
        raw: create(),
        blur_tmp: create(),
        blurred: create(),
        frame: 0,
        previous_view_projection: null
      };
      this.targets.set(renderer, targets);
      return targets;
    }
    /** Darkens what the renderer last drew to its canvas by the game's SSAO, and returns the AO for bloom.
     * unit_scale is game units per Blockbench unit */
    render(renderer, camera, gbuffer, unit_scale) {
      let t = this.getTargets(renderer);
      withRendererState(renderer, (canvas_target) => {
        let e = camera.projectionMatrix.elements;
        let ortho = camera instanceof THREE.OrthographicCamera;
        let d = this.view_depth;
        d.tDepth.value = gbuffer.depth;
        d.uOrtho.value = ortho;
        d.uCameraNear.value = camera.near;
        d.uCameraFar.value = camera.far;
        d.uUnitScale.value = unit_scale;
        let radius_projected = RADIUS * RADIUS_PROJECTED_SCALE * t.width;
        if (ortho) {
          let game_e5 = 1 / Math.tan(THREE.MathUtils.degToRad(GAME_FOV / 2));
          d.uProjInfo.value.set(2 / e[0] * unit_scale, 2 / e[5] * unit_scale, (-1 - e[12]) / e[0] * unit_scale, (-1 - e[13]) / e[5] * unit_scale);
          this.ssao.uniforms.uRadiusProjected.value = radius_projected * e[5] / unit_scale / game_e5;
        } else {
          d.uProjInfo.value.set(-2 / e[0], -2 / e[5], (1 - e[8]) / e[0], (1 - e[9]) / e[5]);
          this.ssao.uniforms.uRadiusProjected.value = radius_projected;
        }
        let view = camera.matrixWorldInverse;
        let normal = new THREE.Vector3(0, 1, 0).transformDirection(view);
        let translation = new THREE.Vector3().setFromMatrixPosition(view);
        d.uGroundPlane.value.set(normal.x, normal.y, normal.z, -normal.dot(translation) * unit_scale);
        d.uViewToWorld.value.makeScale(unit_scale, unit_scale, unit_scale).multiply(camera.matrixWorld).multiply(new THREE.Matrix4().makeScale(1 / unit_scale, 1 / unit_scale, 1 / unit_scale));
        this.quad.draw(renderer, this.linear_z, t.linear_z);
        let u = this.ssao.uniforms;
        u.tLinearZ.value = t.linear_z.texture;
        u.tNormal.value = gbuffer.normal;
        u.tHistory.value = t.blurred.texture;
        u.uViewportSize.value.set(t.width, t.height);
        let view_projection = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
        let previous = t.previous_view_projection ?? view_projection;
        u.uReproject.value.copy(previous).multiply(camera.matrixWorld).multiply(new THREE.Matrix4().makeScale(1 / unit_scale, 1 / unit_scale, 1 / unit_scale));
        t.previous_view_projection = view_projection;
        u.uTemporalSampleOffset.value = t.frame % SAMPLES_COUNT * Math.PI * 2 / SAMPLES_COUNT;
        t.frame++;
        this.quad.draw(renderer, this.ssao, t.raw);
        this.blur.uniforms.uPixelSize.value.set(1 / t.width, 1 / t.height);
        this.blur.uniforms.tSource.value = t.raw.texture;
        this.blur.uniforms.uDirection.value.set(0, 1);
        this.quad.draw(renderer, this.blur, t.blur_tmp);
        this.blur.uniforms.tSource.value = t.blur_tmp.texture;
        this.blur.uniforms.uDirection.value.set(1, 0);
        this.quad.draw(renderer, this.blur, t.blurred);
        this.apply.uniforms.tNormal.value = gbuffer.normal;
        this.apply.uniforms.tAO.value = t.blurred.texture;
        this.quad.draw(renderer, this.apply, canvas_target);
      });
      return t.blurred.texture;
    }
    disposeTargets(targets) {
      [targets.linear_z, targets.raw, targets.blur_tmp, targets.blurred].forEach((target) => target.dispose());
    }
    dispose() {
      this.no_occlusion.dispose();
      this.targets.forEach((targets) => this.disposeTargets(targets));
      this.targets.clear();
      this.quad.dispose();
    }
  };

  // src/ingame_rendering/antialiasing.ts
  var FXAA_SHARPEN_FRAGMENT = `
uniform sampler2D tColor;
uniform vec2 uPixelSize;
varying vec2 vUv;

const float EDGE_THRESHOLD = 0.15;
const float EDGE_THRESHOLD_MIN = 0.0;
const float SUBPIX = 0.0;
const float P0 = 1.5;
const float P1 = 2.0;
const float P2 = 8.0;
const float SHARPEN_STRENGTH = 0.1;

float luma(vec2 uv) {
	return texture2D(tColor, uv).g;
}
float lumaOffset(vec2 uv, vec2 offset) {
	return luma(uv + offset * uPixelSize);
}

vec4 fxaa(vec2 posM) {
	vec2 rcpFrame = uPixelSize;
	vec4 rgbyM = texture2D(tColor, posM);
	float lumaM = rgbyM.g;
	float lumaS = lumaOffset(posM, vec2(0.0, 1.0));
	float lumaE = lumaOffset(posM, vec2(1.0, 0.0));
	float lumaN = lumaOffset(posM, vec2(0.0, -1.0));
	float lumaW = lumaOffset(posM, vec2(-1.0, 0.0));
	float maxSM = max(lumaS, lumaM);
	float minSM = min(lumaS, lumaM);
	float maxESM = max(lumaE, maxSM);
	float minESM = min(lumaE, minSM);
	float maxWN = max(lumaN, lumaW);
	float minWN = min(lumaN, lumaW);
	float rangeMax = max(maxWN, maxESM);
	float rangeMin = min(minWN, minESM);
	float range = rangeMax - rangeMin;
	if (range < max(EDGE_THRESHOLD_MIN, rangeMax * EDGE_THRESHOLD)) return rgbyM;

	float lumaNW = lumaOffset(posM, vec2(-1.0, -1.0));
	float lumaSE = lumaOffset(posM, vec2(1.0, 1.0));
	float lumaNE = lumaOffset(posM, vec2(1.0, -1.0));
	float lumaSW = lumaOffset(posM, vec2(-1.0, 1.0));
	float lumaNS = lumaN + lumaS;
	float lumaWE = lumaW + lumaE;
	float subpixRcpRange = 1.0 / range;
	float subpixNSWE = lumaNS + lumaWE;
	float edgeHorz1 = (-2.0 * lumaM) + lumaNS;
	float edgeVert1 = (-2.0 * lumaM) + lumaWE;
	float lumaNESE = lumaNE + lumaSE;
	float lumaNWNE = lumaNW + lumaNE;
	float edgeHorz2 = (-2.0 * lumaE) + lumaNESE;
	float edgeVert2 = (-2.0 * lumaN) + lumaNWNE;
	float lumaNWSW = lumaNW + lumaSW;
	float lumaSWSE = lumaSW + lumaSE;
	float edgeHorz4 = (abs(edgeHorz1) * 2.0) + abs(edgeHorz2);
	float edgeVert4 = (abs(edgeVert1) * 2.0) + abs(edgeVert2);
	float edgeHorz3 = (-2.0 * lumaW) + lumaNWSW;
	float edgeVert3 = (-2.0 * lumaS) + lumaSWSE;
	float edgeHorz = abs(edgeHorz3) + edgeHorz4;
	float edgeVert = abs(edgeVert3) + edgeVert4;
	float subpixNWSWNESE = lumaNWSW + lumaNESE;
	float lengthSign = rcpFrame.x;
	bool horzSpan = edgeHorz >= edgeVert;
	float subpixA = subpixNSWE * 2.0 + subpixNWSWNESE;
	if (!horzSpan) lumaN = lumaW;
	if (!horzSpan) lumaS = lumaE;
	if (horzSpan) lengthSign = rcpFrame.y;
	float subpixB = (subpixA * (1.0 / 12.0)) - lumaM;
	float gradientN = lumaN - lumaM;
	float gradientS = lumaS - lumaM;
	float lumaNN = lumaN + lumaM;
	float lumaSS = lumaS + lumaM;
	bool pairN = abs(gradientN) >= abs(gradientS);
	float gradient = max(abs(gradientN), abs(gradientS));
	if (pairN) lengthSign = -lengthSign;
	float subpixC = clamp(abs(subpixB) * subpixRcpRange, 0.0, 1.0);

	vec2 posB = posM;
	vec2 offNP = vec2(horzSpan ? rcpFrame.x : 0.0, horzSpan ? 0.0 : rcpFrame.y);
	if (!horzSpan) posB.x += lengthSign * 0.5;
	if (horzSpan) posB.y += lengthSign * 0.5;
	vec2 posN = posB - offNP * P0;
	vec2 posP = posB + offNP * P0;
	float subpixD = ((-2.0) * subpixC) + 3.0;
	float lumaEndN = luma(posN);
	float subpixE = subpixC * subpixC;
	float lumaEndP = luma(posP);
	if (!pairN) lumaNN = lumaSS;
	float gradientScaled = gradient * 1.0 / 4.0;
	float lumaMM = lumaM - lumaNN * 0.5;
	float subpixF = subpixD * subpixE;
	bool lumaMLTZero = lumaMM < 0.0;
	lumaEndN -= lumaNN * 0.5;
	lumaEndP -= lumaNN * 0.5;
	bool doneN = abs(lumaEndN) >= gradientScaled;
	bool doneP = abs(lumaEndP) >= gradientScaled;
	if (!doneN) posN -= offNP * P1;
	bool doneNP = (!doneN) || (!doneP);
	if (!doneP) posP += offNP * P1;
	if (doneNP) {
		if (!doneN) lumaEndN = luma(posN) - lumaNN * 0.5;
		if (!doneP) lumaEndP = luma(posP) - lumaNN * 0.5;
		doneN = abs(lumaEndN) >= gradientScaled;
		doneP = abs(lumaEndP) >= gradientScaled;
		if (!doneN) posN -= offNP * P2;
		if (!doneP) posP += offNP * P2;
	}

	float dstN = horzSpan ? posM.x - posN.x : posM.y - posN.y;
	float dstP = horzSpan ? posP.x - posM.x : posP.y - posM.y;
	bool goodSpanN = (lumaEndN < 0.0) != lumaMLTZero;
	bool goodSpanP = (lumaEndP < 0.0) != lumaMLTZero;
	float spanLengthRcp = 1.0 / (dstP + dstN);
	bool goodSpan = dstN < dstP ? goodSpanN : goodSpanP;
	float subpixG = subpixF * subpixF;
	float pixelOffset = (min(dstN, dstP) * (-spanLengthRcp)) + 0.5;
	float pixelOffsetSubpix = max(goodSpan ? pixelOffset : 0.0, subpixG * SUBPIX);
	if (!horzSpan) posM.x += pixelOffsetSubpix * lengthSign;
	if (horzSpan) posM.y += pixelOffsetSubpix * lengthSign;
	return texture2D(tColor, posM);
}

void main() {
	vec4 color = fxaa(vUv);
	// Sharpens against the neighbours before FXAA, to make up for its blur
	vec4 sum = (4.0 * SHARPEN_STRENGTH + 1.0) * color
		- SHARPEN_STRENGTH * texture2D(tColor, vUv + vec2(-uPixelSize.x, 0.0))
		- SHARPEN_STRENGTH * texture2D(tColor, vUv + vec2(0.0, -uPixelSize.y))
		- SHARPEN_STRENGTH * texture2D(tColor, vUv + vec2(0.0, uPixelSize.y))
		- SHARPEN_STRENGTH * texture2D(tColor, vUv + vec2(uPixelSize.x, 0.0));
	float alpha = clamp(sum.a, 0.0, 1.0);
	gl_FragColor = vec4(clamp(sum.rgb, 0.0, alpha), alpha);
}`;
  var GameAntialiasing = class {
    copies = /* @__PURE__ */ new Map();
    quad = new FullscreenQuad();
    material = this.quad.material(FXAA_SHARPEN_FRAGMENT, { tColor: { value: null }, uPixelSize: { value: new THREE.Vector2() } });
    getCopy(renderer) {
      let size = renderer.getDrawingBufferSize(new THREE.Vector2());
      let copy = this.copies.get(renderer);
      if (copy && copy.image.width == size.x && copy.image.height == size.y) return copy;
      copy?.dispose();
      copy = new THREE.DataTexture(new Uint8Array(size.x * size.y * 4), size.x, size.y, THREE.RGBAFormat);
      copy.minFilter = THREE.LinearFilter;
      copy.magFilter = THREE.LinearFilter;
      this.copies.set(renderer, copy);
      return copy;
    }
    /** Anti-aliases and sharpens what the renderer last drew to its canvas */
    render(renderer) {
      let copy = this.getCopy(renderer);
      withRendererState(renderer, (canvas_target) => {
        renderer.setRenderTarget(canvas_target);
        renderer.copyFramebufferToTexture(new THREE.Vector2(0, 0), copy);
        this.material.uniforms.tColor.value = copy;
        this.material.uniforms.uPixelSize.value.set(1 / copy.image.width, 1 / copy.image.height);
        this.quad.draw(renderer, this.material, canvas_target);
      });
    }
    dispose() {
      this.copies.forEach((copy) => copy.dispose());
      this.copies.clear();
      this.quad.dispose();
    }
  };

  // src/ingame_rendering/index.ts
  var ENVIRONMENTS = {
    world_day: { name: "World, Day", light: 1, world: true },
    // Sunlight bottoms out at 0.125 (WeatherModule.MinSunLightDarkness), and the night sky adds no ambient light
    world_night: { name: "World, Night", light: 0.125, world: true },
    ui_preview: { name: "Inventory and Character Preview", light: 1, world: false }
  };
  function setupInGameRendering() {
    const static_light = { value: new THREE.Vector3(1, 1, 1) };
    const pass = { value: PASS_COLOR };
    const variants = /* @__PURE__ */ new WeakMap();
    const all_variants = /* @__PURE__ */ new Set();
    const gbuffer = new GameGBuffer(pass);
    const ssao = new GameSSAO();
    const antialiasing = new GameAntialiasing();
    const bloom = new GameBloom();
    let environment = ENVIRONMENTS.world_day;
    function prepareShader(shader) {
      let renderer = Preview.selected?.renderer;
      if (settings.antialiasing_bleed_fix.value == false || renderer?.capabilities.isWebGL2 != true) {
        shader = shader.replace(/centroid /g, "");
      }
      return shader;
    }
    function getVariant(original, mode, side) {
      let map = variants.get(original);
      if (!map) {
        map = /* @__PURE__ */ new Map();
        variants.set(original, map);
      }
      let key = mode + "_" + side;
      let material = map.get(key);
      if (!material) {
        material = new THREE.ShaderMaterial({
          uniforms: {
            // Same uniform object as the texture's material, so image swaps and flipbooks carry over
            map: original.uniforms.map,
            uStaticLight: static_light,
            uPass: pass
          },
          defines: { SHADING_MODE: SHADING_MODE_IDS[mode] ?? 0 },
          vertexShader: prepareShader(VERTEX_SHADER),
          fragmentShader: prepareShader(FRAGMENT_SHADER),
          side,
          transparent: true,
          clipping: true,
          // Two outputs, for the geometry pass of the post effects
          glslVersion: THREE.GLSL3
        });
        material.extensions.derivatives = true;
        material.name = original.name;
        map.set(key, material);
        all_variants.add(material);
      }
      material.blending = original.blending;
      return material;
    }
    function isActive() {
      return in_game_toggle.value && isHytaleFormat() && Project?.view_mode == "textured";
    }
    function updateFaces() {
      if (Project && isHytaleFormat()) Canvas.updateAllFaces();
    }
    let options = { enabled: false, environment: "world_day", ambient_occlusion: true, bloom: true, antialiasing: true };
    function applyOptions(result) {
      options = { ...options, ...result };
      environment = ENVIRONMENTS[options.environment] ?? ENVIRONMENTS.world_day;
      static_light.value.setScalar(environment.light);
    }
    const isWorld = (form) => ENVIRONMENTS[form.environment ?? ""]?.world == true;
    let in_game_toggle = new Toggle("hytale_in_game_rendering", {
      name: "In-Game Rendering",
      description: "Render the textured view like the game does: model shading, and in the world its ambient occlusion and the glow of fullbright parts",
      icon: "sports_esports",
      category: "view",
      condition: { formats: FORMAT_IDS },
      default: false,
      tool_config: new ToolConfig("hytale_in_game_rendering", {
        title: "In-Game Rendering",
        width: 320,
        form: {
          enabled: { type: "checkbox", label: "menu.mirror_painting.enabled", value: false, style: "toggle_switch" },
          environment: {
            type: "select",
            label: "Environment",
            value: "world_day",
            description: "Where to see the model: outdoors in the world by day or night, or in the inventory and character preview, which has no post effects",
            options: Object.fromEntries(Object.entries(ENVIRONMENTS).map(([id, option]) => [id, option.name]))
          },
          ambient_occlusion: {
            type: "checkbox",
            label: "Ambient Occlusion",
            value: true,
            style: "toggle_switch",
            condition: isWorld,
            description: "Darkening in creases and where the model meets the ground"
          },
          bloom: {
            type: "checkbox",
            label: "Glow",
            value: true,
            style: "toggle_switch",
            condition: isWorld,
            description: "The bloom around fullbright parts and bright colours"
          },
          antialiasing: {
            type: "checkbox",
            label: "Anti-Aliasing",
            value: true,
            style: "toggle_switch",
            condition: isWorld,
            description: "The game's FXAA and sharpening"
          }
        },
        onFormChange(result) {
          applyOptions(result);
          if (in_game_toggle.value != options.enabled) in_game_toggle.trigger();
        }
      }),
      onChange(value) {
        if (this.tool_config) this.tool_config.options.enabled = value;
        if (value && Project && Project.view_mode != "textured") {
          BarItems.view_mode.change("textured");
        }
        updateFaces();
      }
    });
    track(in_game_toggle);
    if (in_game_toggle.tool_config) applyOptions(in_game_toggle.tool_config.options);
    MenuBar.menus.view.addAction(in_game_toggle, "#viewport");
    let view_mode_listener = Blockbench.on("change_view_mode", ({ view_mode }) => {
      if (in_game_toggle.value && view_mode != "textured") in_game_toggle.trigger();
    });
    track(view_mode_listener);
    const BUTTON_CLASS = "hytale_in_game_button";
    let style = Blockbench.addCSS(`
		.preview .preview_menu .tool.${BUTTON_CLASS} { width: 48px; }
		.preview .preview_menu .tool.${BUTTON_CLASS}.hytale_hidden { display: none !important; }
	`);
    track(style);
    let previews_with_button = /* @__PURE__ */ new WeakSet();
    let buttons_hidden = false;
    function addButton(preview) {
      let view_mode_button = preview.node.querySelector(".preview_menu .preview_view_mode_menu");
      if (!view_mode_button) return;
      previews_with_button.add(preview);
      let node = in_game_toggle.getNode(false);
      node.classList.add(BUTTON_CLASS, "one_is_enough");
      node.classList.toggle("hytale_hidden", buttons_hidden);
      if (Preview.split_screen.enabled && preview != Preview.split_screen.previews[0]) node.style.display = "none";
      let arrow = node.querySelector(".action_more_options");
      if (arrow) arrow.onclick = (event) => {
        event.stopPropagation();
        let config = in_game_toggle.tool_config;
        if (!config) return;
        config.show(node);
        config.object.style.left = "auto";
        config.object.style.right = window.innerWidth - preview.node.getBoundingClientRect().right + "px";
      };
      view_mode_button.after(node);
    }
    function updateButtons() {
      for (let preview of Preview.all) {
        if (!previews_with_button.has(preview)) addButton(preview);
      }
      let hidden = !isHytaleFormat();
      if (hidden == buttons_hidden) return;
      buttons_hidden = hidden;
      document.querySelectorAll(`.${BUTTON_CLASS}`).forEach((node) => node.classList.toggle("hytale_hidden", hidden));
    }
    updateButtons();
    track(
      Blockbench.on("select_project", updateButtons),
      Blockbench.on("unselect_project", updateButtons)
    );
    track({
      delete() {
        document.querySelectorAll(`.${BUTTON_CLASS}`).forEach((node) => node.remove());
        in_game_toggle.tool_config?.delete();
      }
    });
    function swapMaterials({ element }) {
      if (!(element instanceof Cube)) return;
      let cube = element;
      let mesh = cube.mesh;
      if (!isActive()) {
        mesh.layers.disable(IN_GAME_LAYER);
        return;
      }
      let mirrored = cube.stretch.filter((value) => value < 0).length % 2 == 1;
      let side = cube.double_sided ? THREE.DoubleSide : mirrored ? THREE.BackSide : THREE.FrontSide;
      let swap = (material) => {
        if (!(material instanceof THREE.ShaderMaterial) || !material.uniforms.map) return material;
        return getVariant(material, cube.shading_mode, side);
      };
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material);
      mesh.layers.enable(IN_GAME_LAYER);
    }
    Cube.preview_controller.on("update_faces", swapMaterials);
    Cube.preview_controller.on("update_geometry", swapMaterials);
    let post_listener = Blockbench.on("render_frame", () => {
      updateButtons();
      if (!isActive() || !environment.world) return;
      let unit_scale = 1 / (Format.block_size ?? 64);
      for (let preview of Preview.all) {
        if (!preview.canvas.isConnected) continue;
        let buffer = options.ambient_occlusion || options.bloom ? gbuffer.render(preview.renderer, Canvas.scene, preview.camera) : null;
        let ao = buffer && options.ambient_occlusion ? ssao.render(preview.renderer, preview.camera, buffer, unit_scale) : ssao.no_occlusion;
        if (options.antialiasing) antialiasing.render(preview.renderer);
        if (buffer && options.bloom) bloom.render(preview.renderer, buffer, ao);
      }
    });
    track(post_listener);
    track({
      delete() {
        Cube.preview_controller.removeListener("update_faces", swapMaterials);
        Cube.preview_controller.removeListener("update_geometry", swapMaterials);
        let was_active = in_game_toggle.value;
        in_game_toggle.value = false;
        if (was_active) updateFaces();
        all_variants.forEach((material) => material.dispose());
        all_variants.clear();
        gbuffer.dispose();
        ssao.dispose();
        antialiasing.dispose();
        bloom.dispose();
      }
    });
  }

  // src/element_mask/state.ts
  var cached = null;
  function getFacePixelRect2(face, texture) {
    if (face.texture === null || face.getTexture() !== texture) return null;
    const [u1, v1, u2, v2] = face.uv;
    if (u1 == u2 || v1 == v2) return null;
    const factor_x = texture.width / texture.getUVWidth();
    const factor_y = texture.display_height / texture.getUVHeight();
    return [
      Math.max(0, Math.floor(Math.min(u1, u2) * factor_x)),
      Math.max(0, Math.floor(Math.min(v1, v2) * factor_y)),
      Math.min(texture.selection.width, Math.ceil(Math.max(u1, u2) * factor_x)),
      Math.min(texture.selection.height, Math.ceil(Math.max(v1, v2) * factor_y))
    ];
  }
  function hasSelectedPixels(cube, texture) {
    const selection = texture.selection;
    return Object.values(cube.faces).some((face) => {
      const rect = getFacePixelRect2(face, texture);
      if (!rect) return false;
      for (let y = rect[1]; y < rect[3]; y++) {
        for (let x = rect[0]; x < rect[2]; x++) {
          if (selection.getDirect(x, y)) return true;
        }
      }
      return false;
    });
  }
  function getActiveMaskElements() {
    if (!Modes.paint || !isHytaleFormat()) return null;
    const texture = UVEditor.texture;
    if (!texture || !texture.selection.is_custom) return null;
    if (!cached || cached.texture !== texture || cached.cube_count !== Cube.all.length) {
      cached = { texture, cube_count: Cube.all.length, cubes: Cube.all.filter((cube) => hasSelectedPixels(cube, texture)) };
    }
    return cached.cubes.length ? cached.cubes : null;
  }
  var selection_version = 0;
  function getSelectionVersion() {
    return selection_version;
  }
  var synced_cubes = [];
  function selectMaskedCubes() {
    if (!Modes.paint || !isHytaleFormat()) return;
    const cubes = getActiveMaskElements() ?? [];
    if (cubes.length == synced_cubes.length && cubes.every((cube) => synced_cubes.includes(cube))) return;
    synced_cubes = cubes;
    unselectAllElements();
    cubes.forEach((cube) => cube.markAsSelected());
    updateSelection();
  }
  function setupMaskState() {
    const invalidate = () => {
      cached = null;
      selection_version++;
    };
    const original_update = UVEditor.updateSelectionOutline;
    UVEditor.updateSelectionOutline = function(...args) {
      invalidate();
      selectMaskedCubes();
      return original_update.apply(this, args);
    };
    track(
      Blockbench.on("select_mode", invalidate),
      Blockbench.on("select_project", invalidate),
      {
        delete() {
          UVEditor.updateSelectionOutline = original_update;
          cached = null;
          synced_cubes = [];
        }
      }
    );
  }

  // src/element_mask/picking.ts
  function setupElementPicking() {
    const tool = BarItems.selection_tool;
    const texture_click_tool = tool;
    const modifier = new KeybindItem("hytale_select_cubes_modifier", {
      name: "Viewport Area Select (Hold)",
      description: "Hold with the Selection Tool to select elements in the viewport, and with them their whole texture area",
      keybind: new Keybind({ key: 18 }),
      category: "paint"
    });
    track(modifier);
    const cube_mode_toggle = new Toggle("hytale_select_cubes", {
      name: "Viewport Area Select",
      description: "Select elements in the viewport, and with them their whole texture area. Clicking the texture selects the elements using that pixel. Hold the shortcut to use it until you let go.",
      icon: "view_in_ar",
      category: "paint",
      condition: { formats: FORMAT_IDS, modes: ["paint"], method: () => Toolbox.selected.id == "selection_tool" },
      default: false
    });
    track(cube_mode_toggle);
    const brush_toolbar = Toolbars.brush;
    brush_toolbar.add(cube_mode_toggle, brush_toolbar.children.indexOf(BarItems.selection_tool_operation_mode) + 1);
    track({ delete() {
      brush_toolbar.remove(cube_mode_toggle);
    } });
    const deselect = new Action("hytale_paint_deselect", {
      name: "Deselect",
      description: "Clear the texture selection, so painting is no longer limited to it",
      icon: "border_clear",
      category: "paint",
      keybind: new Keybind({ key: "d", ctrl: true, shift: true }),
      condition: { formats: FORMAT_IDS, modes: ["paint"] },
      click() {
        const texture = UVEditor.texture;
        if (!texture || texture.selection.override === false) return;
        Undo.initSelection({ texture_selection: true });
        texture.selection.setOverride(false);
        UVEditor.updateSelectionOutline();
        Undo.finishSelection("Deselect");
      }
    });
    track(deselect);
    cube_mode_toggle.updateKeybindingLabel = function() {
      const text = modifier.keybind.toString();
      [this.menu_node, ...this.nodes].forEach((node) => {
        const label = node.querySelector(".keybinding_label");
        if (label) label.textContent = text;
      });
      return this;
    };
    cube_mode_toggle.updateKeybindingLabel();
    let enabled_by_key = false;
    function isHoldKey(event) {
      return event.which === modifier.keybind.key;
    }
    function onKeyDown(event) {
      if (!isHoldKey(event) || enabled_by_key) return;
      if (!isHytaleFormat() || !Condition(cube_mode_toggle.condition)) return;
      cube_mode_toggle.updateKeybindingLabel();
      cube_mode_toggle.set(true);
      enabled_by_key = true;
    }
    function releaseHoldKey() {
      if (!enabled_by_key) return;
      enabled_by_key = false;
      cube_mode_toggle.set(false);
    }
    function onKeyUp(event) {
      if (isHoldKey(event)) releaseHoldKey();
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", releaseHoldKey);
    track({
      delete() {
        document.removeEventListener("keydown", onKeyDown);
        document.removeEventListener("keyup", onKeyUp);
        window.removeEventListener("blur", releaseHoldKey);
      }
    });
    function isCubeMode(event) {
      return !!cube_mode_toggle.value || isModifierHeld(event);
    }
    function isModifierHeld(event) {
      const kb = modifier.keybind;
      if (kb.key === 18 || kb.alt) return event.altKey || !!Pressing.overrides.alt;
      if (kb.key === 17 || kb.ctrl) return event.ctrlKey || !!Pressing.overrides.ctrl;
      if (kb.key === 16 || kb.shift) return event.shiftKey || !!Pressing.overrides.shift;
      if (kb.key === 91 || kb.meta) return event.metaKey;
      return false;
    }
    function getCubesAtPixel(texture, x, y) {
      return Cube.all.filter((cube) => cube.visibility && Object.values(cube.faces).some((face) => {
        const rect = getFacePixelRect2(face, texture);
        return rect && x >= rect[0] && x < rect[2] && y >= rect[1] && y < rect[3];
      }));
    }
    function getOperation(event) {
      const variation = event && tool.keybind.additionalModifierTriggered(event);
      return variation || BarItems.selection_tool_operation_mode.value;
    }
    function applyCubes(picked, texture, op) {
      const selection = texture.selection;
      if (op == "create") selection.setOverride(false);
      if (selection.override === false) selection.setOverride(null);
      const value = op == "subtract" ? 0 : op == "intersect" ? 2 : 1;
      for (const cube of picked) {
        for (const face of Object.values(cube.faces)) {
          const rect = getFacePixelRect2(face, texture);
          if (!rect) continue;
          for (let x = rect[0]; x < rect[2]; x++) {
            for (let y = rect[1]; y < rect[3]; y++) {
              if (op == "intersect" && !selection.get(x, y)) continue;
              selection.set(x, y, value);
            }
          }
        }
      }
      if (op == "intersect") {
        selection.forEachPixel((_x, _y, value2, i) => {
          selection.array[i] = value2 == 2 ? 1 : 0;
        });
      }
      if (!selection.hasSelection()) selection.clear();
    }
    function selectCubes(picked, texture, event) {
      if (!texture.selected) texture.select();
      Undo.initSelection({ texture_selection: true });
      applyCubes(picked, texture, getOperation(event));
      UVEditor.updateSelectionOutline();
      Undo.finishSelection("Select cube texture area");
    }
    function startBoxSelect(preview, event, clicked) {
      const texture = UVEditor.texture;
      if (!texture || !PointerTarget.requestTarget(PointerTarget.types.paint)) return;
      const target = texture;
      if (!texture.selected) texture.select();
      const selection = texture.selection;
      const box = preview.selection.box;
      const start = { x: event.offsetX, y: event.offsetY, client_x: event.clientX, client_y: event.clientY };
      const before = { override: selection.override, array: selection.array?.slice() ?? null };
      let activated = false;
      Undo.initSelection({ texture_selection: true });
      preview.node.append(box);
      Object.assign(box.style, { left: start.x + "px", top: start.y + "px", width: "0px", height: "0px" });
      function restoreSelection() {
        selection.override = before.override;
        selection.array = before.array?.slice() ?? null;
      }
      function projectPoint(vector) {
        const width_half = 0.5 * preview.canvas.width / window.devicePixelRatio;
        const height_half = 0.5 * preview.canvas.height / window.devicePixelRatio;
        vector.project(preview.camera);
        return [vector.x * width_half + width_half, -vector.y * height_half + height_half];
      }
      function onMove(move) {
        const x = Math.clamp(start.x + move.clientX - start.client_x, -2, preview.width);
        const y = Math.clamp(start.y + move.clientY - start.client_y, -2, preview.height);
        const rect_start = [Math.min(start.x, x), Math.min(start.y, y)];
        const rect_end = [Math.max(start.x, x), Math.max(start.y, y)];
        Object.assign(box.style, {
          left: rect_start[0] + "px",
          top: rect_start[1] + "px",
          width: rect_end[0] - rect_start[0] + "px",
          height: rect_end[1] - rect_start[1] + "px"
        });
        if (rect_end[0] - rect_start[0] + rect_end[1] - rect_start[1] > 40) activated = true;
        if (!activated) return;
        const context = { projectPoint, extend_selection: false, rect_start, rect_end, preview };
        const cubes = Cube.all.filter((cube) => cube.visibility && (cube === clicked || Cube.preview_controller.viewportRectangleOverlap(cube, context)));
        restoreSelection();
        applyCubes(cubes, target, getOperation(move));
        UVEditor.updateSelectionOutline();
      }
      function onUp(up) {
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        box.remove();
        if (!activated) {
          applyCubes(clicked ? [clicked] : [], target, getOperation(up));
          UVEditor.updateSelectionOutline();
        }
        Undo.finishSelection("Select cubes");
      }
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
    }
    const original_canvas_click = tool.onCanvasClick;
    tool.onCanvasClick = function(data) {
      if (!isHytaleFormat()) return original_canvas_click?.call(this, data);
      const cube = data?.element instanceof Cube ? data.element : null;
      const event = data?.event;
      if (event instanceof PointerEvent && Preview.selected && isCubeMode(event)) {
        startBoxSelect(Preview.selected, event, cube);
        return;
      }
      if (!cube) return original_canvas_click?.call(this, data);
      const texture = cube.faces[data.face]?.getTexture() ?? UVEditor.texture;
      if (texture) selectCubes([cube], texture, event instanceof MouseEvent ? event : void 0);
    };
    const original_texture_click = texture_click_tool.onTextureEditorClick;
    texture_click_tool.onTextureEditorClick = function(texture, x, y, event) {
      if (!texture || !isHytaleFormat() || !isCubeMode(event)) {
        return original_texture_click?.call(this, texture, x, y, event);
      }
      const cubes = getCubesAtPixel(texture, Math.floor(x), Math.floor(y));
      if (cubes.length) selectCubes(cubes, texture, event);
      return false;
    };
    function onOutlinerClick(event) {
      if (!Modes.paint || !isHytaleFormat() || Toolbox.selected.id != "selection_tool") return;
      const texture = UVEditor.texture;
      const row = event.target instanceof HTMLElement && event.target.closest(".outliner_node");
      const node = row ? OutlinerNode.uuids[row.id] : null;
      if (!texture || !node) return;
      const cubes = [];
      if (node instanceof Cube) cubes.push(node);
      if (node instanceof Group) node.forEachChild((child) => {
        if (child instanceof Cube) cubes.push(child);
      }, Cube);
      const visible = cubes.filter((cube) => cube.visibility);
      if (visible.length) selectCubes(visible, texture, event);
    }
    const outliner_node = Panels.outliner.node;
    outliner_node.addEventListener("click", onOutlinerClick);
    track({
      delete() {
        outliner_node.removeEventListener("click", onOutlinerClick);
        tool.onCanvasClick = original_canvas_click;
        texture_click_tool.onTextureEditorClick = original_texture_click;
      }
    });
  }

  // src/element_mask/xray.ts
  var TEXTURE_OPACITY = 0.3;
  var TINT_OPACITY = 0.12;
  var ALPHA_TEST = 0.05;
  var DEPTH_RENDER_ORDER = 20;
  var COLOUR_RENDER_ORDER = 21;
  var SHADER_MAIN = /void\s+main\s*\(\s*(void)?\s*\)\s*\{/;
  function setupMaskXray() {
    const ghosts = /* @__PURE__ */ new Map();
    const ghost_materials = /* @__PURE__ */ new Map();
    const selected_materials = /* @__PURE__ */ new Map();
    const no_material = new THREE.MeshBasicMaterial({ visible: false });
    const selection_mask = { value: null };
    let mask_key = null;
    let masked = null;
    const scene2 = Canvas.scene;
    const container = new THREE.Object3D();
    container.name = "hytale_mask_xray";
    scene2.add(container);
    Canvas.gizmos.push(container);
    function getXrayMask() {
      if (!Toolbox.selected.paintTool || Toolbox.selected.id == "selection_tool") return null;
      return getActiveMaskElements();
    }
    function updateSelectionMask(texture) {
      const version = getSelectionVersion();
      if (mask_key && mask_key.texture === texture && mask_key.version === version) return;
      mask_key = { texture, version };
      const { width, height, array } = texture.selection;
      const data = new Uint8Array(width * height);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          data[(height - 1 - y) * width + x] = array[y * width + x] ? 255 : 0;
        }
      }
      const mask = new THREE.DataTexture(data, width, height, THREE.LuminanceFormat);
      mask.magFilter = mask.minFilter = THREE.NearestFilter;
      mask.unpackAlignment = 1;
      mask.needsUpdate = true;
      selection_mask.value?.dispose();
      selection_mask.value = mask;
    }
    function getSelectedMaterial(source) {
      if (!(source instanceof THREE.ShaderMaterial) || source !== UVEditor.texture?.getMaterial()) return no_material;
      if (!SHADER_MAIN.test(source.fragmentShader)) return no_material;
      let material = selected_materials.get(source);
      if (!material) {
        material = new THREE.ShaderMaterial({
          // Same uniform objects, so texture, lighting and highlight updates carry over
          uniforms: { ...source.uniforms, selection_mask },
          vertexShader: source.vertexShader,
          fragmentShader: source.fragmentShader.replace(
            SHADER_MAIN,
            "uniform sampler2D selection_mask;\n$&\n	if (texture2D(selection_mask, vUv).r < 0.5) discard;"
          ),
          transparent: true,
          blending: source.blending,
          side: source.side,
          clipping: source.clipping
        });
        selected_materials.set(source, material);
      }
      return material;
    }
    function getGhostMaterials(source) {
      let materials = ghost_materials.get(source);
      if (!materials) {
        const offset = { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 };
        const depth = new THREE.MeshBasicMaterial({ ...offset, transparent: true, colorWrite: false, alphaTest: ALPHA_TEST });
        const colour = new THREE.MeshBasicMaterial({ ...offset, transparent: true, depthWrite: false, depthFunc: THREE.LessEqualDepth });
        materials = { depth, colour };
        ghost_materials.set(source, materials);
      }
      const map = source instanceof THREE.ShaderMaterial ? source.uniforms.map?.value : null;
      const texture = map instanceof THREE.Texture ? map : null;
      for (const material of [materials.depth, materials.colour]) {
        if (!texture != !material.map) material.needsUpdate = true;
        material.map = texture;
        material.side = source.side;
      }
      materials.colour.opacity = texture ? TEXTURE_OPACITY : TINT_OPACITY;
      return materials;
    }
    const skipOffscreenDepth = (renderer, _scene, _camera, _geometry, material) => {
      material.depthWrite = renderer.getRenderTarget() === null;
    };
    const skipOffscreenColour = (renderer, _scene, _camera, _geometry, material) => {
      material.colorWrite = renderer.getRenderTarget() === null;
    };
    const skipOffscreen = (renderer, _scene, _camera, _geometry, material) => {
      material.colorWrite = material.depthWrite = renderer.getRenderTarget() === null;
    };
    let muted = null;
    const muteOnScreen = (renderer, _scene, _camera, _geometry, material) => {
      if (renderer.getRenderTarget() !== null || !container.visible) return;
      muted = { material, colorWrite: material.colorWrite, depthWrite: material.depthWrite };
      material.colorWrite = material.depthWrite = false;
    };
    const unmute = () => {
      if (!muted) return;
      muted.material.colorWrite = muted.colorWrite;
      muted.material.depthWrite = muted.depthWrite;
      muted = null;
    };
    function createCopy(render_order, onBeforeRender2) {
      const copy = new THREE.Mesh();
      copy.matrixAutoUpdate = false;
      copy.renderOrder = render_order;
      copy.onBeforeRender = onBeforeRender2;
      container.add(copy);
      return copy;
    }
    function syncCopy(copy, mesh, visible, getMaterial) {
      copy.visible = visible;
      copy.geometry = mesh.geometry;
      copy.material = Array.isArray(mesh.material) ? mesh.material.map(getMaterial) : getMaterial(mesh.material);
      copy.matrix.copy(mesh.matrixWorld);
      copy.matrixWorldNeedsUpdate = true;
    }
    function hasVisibleParents(object) {
      for (let parent = object.parent; parent; parent = parent.parent) {
        if (!parent.visible) return false;
        if (parent === scene2) return true;
      }
      return false;
    }
    function ghostCube(cube, is_masked) {
      const mesh = cube.mesh;
      let ghost = ghosts.get(cube);
      if (ghost && (ghost.mesh !== mesh || ghost.masked !== is_masked)) {
        unghostCube(cube);
        ghost = void 0;
      }
      if (!mesh) return;
      if (!ghost) {
        ghost = {
          mesh,
          masked: is_masked,
          depth: createCopy(DEPTH_RENDER_ORDER, skipOffscreenDepth),
          colour: createCopy(COLOUR_RENDER_ORDER, skipOffscreenColour),
          selected: is_masked ? createCopy(0, skipOffscreen) : null
        };
        if (is_masked) {
          mesh.onBeforeRender = muteOnScreen;
          mesh.onAfterRender = unmute;
        }
        ghosts.set(cube, ghost);
      }
      if (!is_masked) mesh.visible = false;
      const visible = cube.visibility && hasVisibleParents(mesh);
      syncCopy(ghost.depth, mesh, visible, (material) => getGhostMaterials(material).depth);
      syncCopy(ghost.colour, mesh, visible, (material) => getGhostMaterials(material).colour);
      if (ghost.selected) syncCopy(ghost.selected, mesh, visible, getSelectedMaterial);
    }
    function unghostCube(cube) {
      const ghost = ghosts.get(cube);
      if (!ghost) return;
      container.remove(ghost.depth, ghost.colour);
      if (ghost.selected) container.remove(ghost.selected);
      if (ghost.masked) {
        ghost.mesh.onBeforeRender = THREE.Object3D.prototype.onBeforeRender;
        ghost.mesh.onAfterRender = THREE.Object3D.prototype.onAfterRender;
      } else {
        ghost.mesh.visible = cube.visibility;
      }
      ghosts.delete(cube);
    }
    function disposeMaterials() {
      ghost_materials.forEach(({ depth, colour }) => {
        depth.dispose();
        colour.dispose();
      });
      ghost_materials.clear();
      selected_materials.forEach((material) => material.dispose());
      selected_materials.clear();
      selection_mask.value?.dispose();
      selection_mask.value = null;
      mask_key = null;
    }
    function update() {
      const elements = getXrayMask();
      masked = elements && new Set(elements);
      for (const [cube, ghost] of ghosts) {
        if (!masked || cube.mesh !== ghost.mesh) unghostCube(cube);
      }
      if (!masked) {
        if (ghost_materials.size) disposeMaterials();
        return;
      }
      updateSelectionMask(UVEditor.texture);
      for (const cube of Cube.all) {
        ghostCube(cube, masked.has(cube));
      }
    }
    const frame_listener = Blockbench.on("render_frame", update);
    function onUpdateVisibility({ element }) {
      if (masked && element instanceof Cube && !masked.has(element)) ghostCube(element, false);
    }
    Cube.preview_controller.on("update_visibility", onUpdateVisibility);
    const { onBeforeRender, onAfterRender } = scene2;
    function showCubesWithoutGizmos(show) {
      if (container.visible) return;
      ghosts.forEach((ghost, cube) => {
        if (!ghost.masked) ghost.mesh.visible = show && cube.visibility;
      });
    }
    scene2.onBeforeRender = (...args) => {
      showCubesWithoutGizmos(true);
      onBeforeRender.apply(scene2, args);
    };
    scene2.onAfterRender = (...args) => {
      showCubesWithoutGizmos(false);
      onAfterRender.apply(scene2, args);
    };
    track(frame_listener, {
      delete() {
        Cube.preview_controller.removeListener("update_visibility", onUpdateVisibility);
        scene2.onBeforeRender = onBeforeRender;
        scene2.onAfterRender = onAfterRender;
        for (const cube of ghosts.keys()) unghostCube(cube);
        disposeMaterials();
        no_material.dispose();
        scene2.remove(container);
        Canvas.gizmos.remove(container);
      }
    });
  }

  // src/element_mask/index.ts
  function setupElementMask() {
    setupMaskState();
    setupElementPicking();
    setupMaskXray();
  }

  // src/plugin.ts
  BBPlugin.register("hytale_plugin", {
    title: "Hytale Models",
    author: "JannisX11, Kanno",
    icon: "icon.png",
    version: package_default.version,
    description: "Create models and animations for Hytale",
    tags: ["Hytale"],
    variant: "both",
    min_version: "5.2.0",
    await_loading: true,
    has_changelog: true,
    creation_date: "2025-12-22",
    contributes: {
      formats: FORMAT_IDS,
      open_extensions: ["blockymodel"]
    },
    repository: "https://github.com/JannisX11/hytale-blockbench-plugin",
    bug_tracker: "https://github.com/JannisX11/hytale-blockbench-plugin/issues",
    contributors: ["Hedaox", "MelodicAlbuild"],
    onload() {
      setupFormats();
      setupElements();
      setupQuadConversion();
      setupPivotControl();
      setupGroupRotation();
      setupRotationGizmo();
      setupPivotGizmo();
      setupAnimation();
      setupAnimationCodec();
      setupAttachments();
      setupFirstPerson();
      setupOutlinerFilter();
      setupChecks();
      setupModelInfo();
      setupPhotoshopTools();
      setupTexturePaste();
      setupUVCycling();
      setupUVSelect();
      setupTextureHandling();
      setupAltDuplicate();
      setupNameOverlap();
      setupUVOutline();
      setupMirrorFix();
      setupChangeOrientation();
      setupPreviewScenes();
      setupUVCanvasResize();
      setupShortcuts();
      setupUITweaks();
      setupPivotSnap();
      setupNondestructiveUVMove();
      setupUVFill();
      setupEraserLockAlpha();
      setupBrushConstrain();
      setupMirrorModeling();
      setupUVLinkVariants();
      setupUVDragView();
      setupInGameRendering();
      setupElementMask();
      let panel_setup_listener;
      function showCollectionPanel() {
        const local_storage_key = "hytale_plugin:collection_panel_setup";
        if (localStorage.getItem(local_storage_key)) return true;
        if (!Modes.edit) return false;
        if (Panels.collections.slot == "hidden") {
          Panels.collections.moveTo("right_bar");
        }
        if (Panels.collections.folded) {
          Panels.collections.fold();
        }
        if (panel_setup_listener) {
          panel_setup_listener.delete();
          panel_setup_listener = void 0;
        }
        localStorage.setItem(local_storage_key, "true");
        return true;
      }
      if (!showCollectionPanel()) {
        panel_setup_listener = Blockbench.on("select_mode", showCollectionPanel);
      }
      let on_finish_edit = Blockbench.on("generate_texture_template", (arg) => {
        for (let element of arg.elements) {
          if (element instanceof Cube == false) continue;
          element.autouv = 1;
        }
      });
      track(on_finish_edit);
      let pivot_marker = new CustomPivotMarker();
      track(pivot_marker);
      let group_pivot_indicator = new GroupPivotIndicator();
      track(group_pivot_indicator);
    },
    onunload() {
      cleanup();
    }
  });
})();
//! Copyright (C) 2025 Hypixel Studios Canada inc.
//! Licensed under the GNU General Public License, see LICENSE.MD
