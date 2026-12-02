import MofanItemLootable from '../data/base-item-lootable.mjs';
import { prepareActiveEffectCategories } from '../helpers/effects.mjs';
import {
  checkDisciplinePrerequisites,
  getDisciplinePoints,
  removeFeaturesForDiscipline,
  syncActorDisciplineFeatures,
} from '../helpers/disciplines.mjs';
import { adjustSkillTraining } from '../helpers/skills.mjs';
import {
  getOwnedSpecies,
  syncActorSpeciesFeatures,
} from '../helpers/species.mjs';
import {
  constrainSheetResize,
  measureSheetChrome,
} from '../helpers/window-resize.mjs';

const { api, sheets } = foundry.applications;

/**
 * Extend the basic ActorSheet with some very simple modifications
 * @extends {ActorSheetV2}
 */
export class MofanActorSheet extends api.HandlebarsApplicationMixin(
  sheets.ActorSheetV2
) {
  constructor(options = {}) {
    super(options);
    this.#dragDrop = this.#createDragDropHandlers();
  }

  /** Fallback if the skills column cannot be measured yet. */
  static #DEFAULT_MIN_HEIGHT = 720;

  /** @override */
  static DEFAULT_OPTIONS = {
    classes: ['mofan-vtt', 'actor'],
    window: {
      resizable: true,
    },
    position: {
      width: 600,
      height: 750,
    },
    actions: {
      onEditImage: this._onEditImage,
      viewDoc: this._viewDoc,
      createDoc: this._createDoc,
      deleteDoc: this._deleteDoc,
      toggleEffect: this._toggleEffect,
      roll: this._onRoll,
      increaseDisciplineLevel: this._increaseDisciplineLevel,
      decreaseDisciplineLevel: this._decreaseDisciplineLevel,
      cycleSkillTraining: this._cycleSkillTraining,
      clearSpecies: this._clearSpecies,
    },
    // Custom property that's merged into `this.options`
    dragDrop: [{ dragSelector: '[data-drag]', dropSelector: null }],
    form: {
      submitOnChange: true,
    },
  };

  /** @override */
  static PARTS = {
    header: {
      template: 'systems/mofan-vtt/templates/actor/header.hbs',
    },
    tabs: {
      // Foundry-provided generic template
      template: 'templates/generic/tab-navigation.hbs',
    },
    character: {
      template: 'systems/mofan-vtt/templates/actor/character.hbs',
    },
    biography: {
      template: 'systems/mofan-vtt/templates/actor/biography.hbs',
    },
    inventory: {
      template: 'systems/mofan-vtt/templates/actor/inventory.hbs',
    },
    spells: {
      template: 'systems/mofan-vtt/templates/actor/spells.hbs',
    },
    effects: {
      template: 'systems/mofan-vtt/templates/actor/effects.hbs',
    },
  };

  /** @override */
  _configureRenderOptions(options) {
    super._configureRenderOptions(options);
    // Not all parts always render
    options.parts = ['header', 'tabs', 'character'];
    // Don't show the other tabs if only limited view
    if (this.document.limited) return;
    // Control which parts show based on document subtype
    switch (this.document.type) {
      case 'character':
        options.parts.push('inventory', 'spells', 'effects');
        break;
      case 'npc':
        options.parts.push('inventory', 'effects');
        break;
    }
    // Add biography at the end of the nav pane
    options.parts.push('biography');
  }

  /* -------------------------------------------- */

  /** @override */
  async _prepareContext(options) {
    // Output initialization
    const context = {
      // Validates both permissions and compendium status
      editable: this.isEditable,
      owner: this.document.isOwner,
      limited: this.document.limited,
      // Add the actor document.
      actor: this.actor,
      // Add the actor's data to context.data for easier access, as well as flags.
      system: this.actor.system,
      flags: this.actor.flags,
      // Adding a pointer to CONFIG.MOFAN
      config: CONFIG.MOFAN,
      tabs: this._getTabs(options.parts),
      // Necessary for formInput and formFields helpers
      fields: this.document.schema.fields,
      systemFields: this.document.system.schema.fields,
      isCharacter: this.actor.type === 'character',
      disciplinePoints: getDisciplinePoints(this.actor),
      // These are declared schema fields now (§5.3), always computed in
      // prepareDerivedData, so there is nothing to fall back from — a `?? 0` here
      // would only hide a computation that never ran.
      healthBase: this.actor.system.health.base,
      healthSpeciesBonus: this.actor.system.health.speciesBonus,
      healthFortitude: this.actor.system.health.fortitude,
      healthDisciplineBonus: this.actor.system.health.disciplineBonus,
    };

    const ownedSpecies = getOwnedSpecies(this.actor);
    if (ownedSpecies) {
      const sizeKey = ownedSpecies.system.size;
      const sizeLabelKey = CONFIG.MOFAN.speciesSizes[sizeKey];
      context.ownedSpecies = {
        _id: ownedSpecies.id,
        name: ownedSpecies.name,
        img: ownedSpecies.img,
        size: sizeKey,
        sizeLabel: sizeLabelKey ? game.i18n.localize(sizeLabelKey) : sizeKey,
      };
    } else {
      context.ownedSpecies = null;
    }

    // Offloading context prep to a helper function
    this._prepareItems(context);

    return context;
  }

  /** @override */
  async _preparePartContext(partId, context) {
    switch (partId) {
      case 'character':
      case 'spells':
      case 'inventory':
        context.tab = context.tabs[partId];
        break;
      case 'biography':
        context.tab = context.tabs[partId];
        // Enrich biography info for display
        // Enrichment turns text like `[[/r 1d20]]` into buttons
        context.enrichedBiography = await TextEditor.enrichHTML(
          this.actor.system.biography,
          {
            // Whether to show secret blocks in the finished html
            secrets: this.document.isOwner,
            // Data to fill in for inline rolls
            rollData: this.actor.getRollData(),
            // Relative UUID resolution
            relativeTo: this.actor,
          }
        );
        break;
      case 'effects':
        context.tab = context.tabs[partId];
        // Prepare active effects
        context.effects = prepareActiveEffectCategories(
          // A generator that returns all effects stored on the actor
          // as well as any items
          this.actor.allApplicableEffects()
        );
        break;
    }
    return context;
  }

  /**
   * Generates the data for the generic tab navigation template
   * @param {string[]} parts An array of named template parts to render
   * @returns {Record<string, Partial<ApplicationTab>>}
   * @protected
   */
  _getTabs(parts) {
    // If you have sub-tabs this is necessary to change
    const tabGroup = 'primary';
    // Default tab for first time it's rendered this session
    if (!this.tabGroups[tabGroup]) this.tabGroups[tabGroup] = 'character';
    return parts.reduce((tabs, partId) => {
      const tab = {
        cssClass: '',
        group: tabGroup,
        // Matches tab property to
        id: '',
        // FontAwesome Icon, if you so choose
        icon: '',
        // Run through localization
        label: 'MOFAN.Actor.Tabs.',
      };
      switch (partId) {
        case 'header':
        case 'tabs':
          return tabs;
        case 'biography':
          tab.id = 'biography';
          tab.label += 'Biography';
          break;
        case 'character':
          tab.id = 'character';
          tab.label += 'Character';
          break;
        case 'inventory':
          tab.id = 'inventory';
          tab.label += 'Inventory';
          break;
        case 'spells':
          tab.id = 'spells';
          tab.label += 'Spells';
          break;
        case 'effects':
          tab.id = 'effects';
          tab.label += 'Effects';
          break;
      }
      if (this.tabGroups[tabGroup] === tab.id) tab.cssClass = 'active';
      tabs[partId] = tab;
      return tabs;
    }, {});
  }

  /**
   * Organize and classify Items for Actor sheets.
   *
   * @param {object} context The context object to mutate
   */
  _prepareItems(context) {
    const disciplines = [];
    const innateFeatures = [];
    const featuresByParent = new Map();
    const spells = {
      0: [],
      1: [],
      2: [],
      3: [],
      4: [],
      5: [],
      6: [],
      7: [],
      8: [],
      9: [],
    };

    const sectionsByType = Object.fromEntries(
      CONFIG.MOFAN.lootableInventoryTypes.map((type) => [type, []])
    );

    for (let i of this.document.items) {
      if (i.system instanceof MofanItemLootable) {
        const bucket = sectionsByType[i.type];
        if (bucket) bucket.push(i);
      } else if (i.type === 'discipline') {
        disciplines.push(i);
      } else if (i.type === 'innateFeature') {
        innateFeatures.push(i);
      } else if (i.type === 'feature') {
        const parent = i.system.parentDiscipline || '';
        if (!featuresByParent.has(parent)) featuresByParent.set(parent, []);
        featuresByParent.get(parent).push(i);
      } else if (i.type === 'spell') {
        if (i.system.spellLevel != undefined) {
          spells[i.system.spellLevel].push(i);
        }
      }
    }

    for (const s of Object.values(spells)) {
      s.sort((a, b) => (a.sort || 0) - (b.sort || 0));
    }

    context.inventorySections = CONFIG.MOFAN.lootableInventoryTypes.map(
      (type) => ({
        type,
        label: game.i18n.localize(`TYPES.Item.${type}`),
        items: (sectionsByType[type] ?? []).sort(
          (a, b) => (a.sort || 0) - (b.sort || 0)
        ),
      })
    );
    context.disciplines = disciplines
      .sort((a, b) => (a.sort || 0) - (b.sort || 0))
      .map((discipline) => {
        const sourceUuid = discipline.system.sourceUuid || '';
        const features = (featuresByParent.get(sourceUuid) ?? []).sort(
          (a, b) => (a.sort || 0) - (b.sort || 0)
        );
        return {
          _id: discipline.id,
          name: discipline.name,
          img: discipline.img,
          sort: discipline.sort,
          system: discipline.system,
          features,
        };
      });
    context.innateFeatures = innateFeatures.sort(
      (a, b) => (a.sort || 0) - (b.sort || 0)
    );
    context.spells = spells;
  }

  /**
   * Actions performed after any render of the Application.
   * Post-render steps are not awaited by the render process.
   * @param {ApplicationRenderContext} context      Prepared context data
   * @param {RenderOptions} options                 Provided render options
   * @protected
   * @override
   */
  _onRender(context, options) {
    this.#dragDrop.forEach((d) => d.bind(this.element));
    this.#disableOverrides();
    this.#cacheSkillsMinHeight();
    this.#bindSkillTrainingContextMenu();
  }

  /**
   * Allow horizontal and vertical resize, but not below the default width
   * or shorter than the header + full skills list.
   * @param {object} position
   * @returns {object}
   * @protected
   * @override
   */
  _updatePosition(position) {
    return super._updatePosition(
      constrainSheetResize(
        position,
        this.options.position?.width ?? 600,
        this.#getMinimumHeight()
      )
    );
  }

  /**
   * @returns {number}
   */
  #getMinimumHeight() {
    const el = this.element;
    if (!el) return MofanActorSheet.#DEFAULT_MIN_HEIGHT;

    this.#cacheSkillsMinHeight();

    const grid = el.querySelector('.tab.character > .grid');
    let gridMargin = 0;
    if (grid) {
      const cs = getComputedStyle(grid);
      gridMargin =
        (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
    }

    const chrome = measureSheetChrome(el, gridMargin + 24);
    const skills = this.#skillsMinHeight || 360;
    return Math.max(MofanActorSheet.#DEFAULT_MIN_HEIGHT, Math.ceil(chrome + skills));
  }

  #cacheSkillsMinHeight() {
    const skills = this.element?.querySelector(
      '.tab.character .sidebar .skills-section'
    );
    if (!skills) return;
    const height = skills.scrollHeight || skills.offsetHeight;
    if (height > 0) this.#skillsMinHeight = height;
  }

  #bindSkillTrainingContextMenu() {
    const el = this.element;
    // Foundry swaps the application element on render, so a one-shot boolean guard
    // leaves the listener behind on a detached node and right-click silently dies
    // after the first re-render. Track the element itself instead: a replacement
    // gets bound, a reused one is left alone.
    if (!el || this.#skillTrainingContextElements.has(el)) return;
    this.#skillTrainingContextElements.add(el);
    el.addEventListener('contextmenu', this.#onSkillTrainingContextMenuBound);
  }

  /**
   * Right-click a training icon to decrease rank (no wrap).
   * @param {PointerEvent} event
   */
  #onSkillTrainingContextMenu(event) {
    const target = event.target.closest('[data-action="cycleSkillTraining"]');
    if (!target || !this.element.contains(target)) return;
    event.preventDefault();
    // Pass the direction explicitly. This listener only ever fires for a right-click,
    // so deriving it from event.button adds an assumption for no benefit — and a
    // contextmenu event whose button reads 0 would advance instead of reduce.
    MofanActorSheet._cycleSkillTraining.call(this, event, target, -1);
  }

  /**************
   *
   *   ACTIONS
   *
   **************/

  /**
   * Handle changing a Document's image.
   *
   * @this MofanActorSheet
   * @param {PointerEvent} event   The originating click event
   * @param {HTMLElement} target   The capturing HTML element which defined a [data-action]
   * @returns {Promise}
   * @protected
   */
  static async _onEditImage(event, target) {
    const attr = target.dataset.edit;
    const current = foundry.utils.getProperty(this.document, attr);
    const { img } =
      this.document.constructor.getDefaultArtwork?.(this.document.toObject()) ??
      {};
    const fp = new FilePicker({
      current,
      type: 'image',
      redirectToRoot: img ? [img] : [],
      callback: (path) => {
        this.document.update({ [attr]: path });
      },
      top: this.position.top + 40,
      left: this.position.left + 10,
    });
    return fp.browse();
  }

  /**
   * Renders an embedded document's sheet
   *
   * @this MofanActorSheet
   * @param {PointerEvent} event   The originating click event
   * @param {HTMLElement} target   The capturing HTML element which defined a [data-action]
   * @protected
   */
  static async _viewDoc(event, target) {
    const doc = this._getEmbeddedDocument(target);
    doc.sheet.render(true);
  }

  /**
   * Handles item deletion
   *
   * @this MofanActorSheet
   * @param {PointerEvent} event   The originating click event
   * @param {HTMLElement} target   The capturing HTML element which defined a [data-action]
   * @protected
   */
  static async _deleteDoc(event, target) {
    const doc = this._getEmbeddedDocument(target);
    if (doc?.documentName === 'Item' && doc.type === 'discipline') {
      const sourceUuid = doc.system.sourceUuid;
      await doc.delete();
      if (sourceUuid) await removeFeaturesForDiscipline(this.actor, sourceUuid);
      return;
    }
    await doc.delete();
  }

  /**
   * Remove the owned Species (cleanup of innate Features happens in Item._onDelete).
   *
   * @this MofanActorSheet
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static async _clearSpecies(event, target) {
    if (!this.isEditable) return;
    const species = getOwnedSpecies(this.actor);
    if (!species) return;
    const confirmed = await this._confirm(
      game.i18n.localize('MOFAN.Actor.SpeciesClearTitle'),
      game.i18n.format('MOFAN.Actor.SpeciesClearContent', {
        name: species.name,
      })
    );
    if (confirmed) await species.delete();
  }

  /**
   * Handle creating a new Owned Item or ActiveEffect for the actor using initial data defined in the HTML dataset
   *
   * @this MofanActorSheet
   * @param {PointerEvent} event   The originating click event
   * @param {HTMLElement} target   The capturing HTML element which defined a [data-action]
   * @private
   */
  static async _createDoc(event, target) {
    // Retrieve the configured document class for Item or ActiveEffect
    const docCls = getDocumentClass(target.dataset.documentClass);
    // Prepare the document creation data by initializing it a default name.
    const docData = {
      name: docCls.defaultName({
        // defaultName handles an undefined type gracefully
        type: target.dataset.type,
        parent: this.actor,
      }),
    };
    // Loop through the dataset and add it to our docData
    for (const [dataKey, value] of Object.entries(target.dataset)) {
      // These data attributes are reserved for the action handling
      if (['action', 'documentClass'].includes(dataKey)) continue;
      // Nested properties require dot notation in the HTML, e.g. anything with `system`
      // An example exists in spells.hbs, with `data-system.spell-level`
      // which turns into the dataKey 'system.spellLevel'
      foundry.utils.setProperty(docData, dataKey, value);
    }

    if (docData.type === 'discipline') {
      return this._acquireDiscipline(docData);
    }
    if (docData.type === 'species') {
      return this._acquireSpecies(docData);
    }

    // Finally, create the embedded document!
    await docCls.create(docData, { parent: this.actor });
  }

  /**
   * @this MofanActorSheet
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static async _increaseDisciplineLevel(event, target) {
    const item = this._getEmbeddedDocument(target);
    if (!item || item.type !== 'discipline') return;
    await this._changeDisciplineLevel(item, 1);
  }

  /**
   * @this MofanActorSheet
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static async _decreaseDisciplineLevel(event, target) {
    const item = this._getEmbeddedDocument(target);
    if (!item || item.type !== 'discipline') return;
    await this._changeDisciplineLevel(item, -1);
  }

  /**
   * Cycle a skill's training rank. Left-click increases (stops at Legendary);
   * right-click decreases (stops at Untrained).
   *
   * @this MofanActorSheet
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   * @param {-1|null} [direction]  Explicit step; -1 from the contextmenu path.
   */
  static async _cycleSkillTraining(event, target, direction = null) {
    event.preventDefault();
    if (!this.isEditable) return;
    const skill = target.dataset.skill;
    if (!skill || !(skill in this.actor.system.skills)) return;
    const current = this.actor.system.skills[skill].training ?? 0;
    // Clicks fall back to the button check; the right-click path states its direction
    // outright so it cannot be mistaken for an advance.
    const delta = direction ?? (event.button === 2 ? -1 : 1);
    const next = adjustSkillTraining(current, delta);
    if (next === current) return;
    await this.actor.update({
      [`system.skills.${skill}.training`]: next,
    });
  }

  /**
   * Determines effect parent to pass to helper
   *
   * @this MofanActorSheet
   * @param {PointerEvent} event   The originating click event
   * @param {HTMLElement} target   The capturing HTML element which defined a [data-action]
   * @private
   */
  static async _toggleEffect(event, target) {
    const effect = this._getEmbeddedDocument(target);
    await effect.update({ disabled: !effect.disabled });
  }

  /**
   * Handle clickable rolls.
   *
   * @this MofanActorSheet
   * @param {PointerEvent} event   The originating click event
   * @param {HTMLElement} target   The capturing HTML element which defined a [data-action]
   * @protected
   */
  static async _onRoll(event, target) {
    event.preventDefault();
    const dataset = target.dataset;

    // Handle item rolls.
    switch (dataset.rollType) {
      case 'item':
        const item = this._getEmbeddedDocument(target);
        if (item) return item.roll();
    }

    // Handle rolls that supply the formula directly.
    if (dataset.roll) {
      let label = dataset.label ? `[rolling] ${dataset.label}` : '';
      let roll = new Roll(dataset.roll, this.actor.getRollData());
      await roll.toMessage({
        speaker: ChatMessage.getSpeaker({ actor: this.actor }),
        flavor: label,
        rollMode: game.settings.get('core', 'rollMode'),
      });
      return roll;
    }
  }

  /** Helper Functions */

  /**
   * Fetches the embedded document representing the containing HTML element
   *
   * @param {HTMLElement} target    The element subject to search
   * @returns {Item | ActiveEffect} The embedded Item or ActiveEffect
   */
  _getEmbeddedDocument(target) {
    const docRow = target.closest('[data-document-class]');
    if (!docRow) return console.warn('Could not find document class');
    if (docRow.dataset.documentClass === 'Item') {
      return this.actor.items.get(docRow.dataset.itemId);
    } else if (docRow.dataset.documentClass === 'ActiveEffect') {
      const parent =
        docRow.dataset.parentId === this.actor.id
          ? this.actor
          : this.actor.items.get(docRow?.dataset.parentId);
      return parent.effects.get(docRow?.dataset.effectId);
    } else return console.warn('Could not find document class');
  }

  /**
   * Confirm dialog helper using DialogV2 when available.
   * @param {string} title
   * @param {string} content
   * @returns {Promise<boolean>}
   */
  async _confirm(title, content) {
    if (foundry.applications?.api?.DialogV2?.confirm) {
      return foundry.applications.api.DialogV2.confirm({
        window: { title },
        content: `<p>${content}</p>`,
      });
    }
    return Dialog.confirm({ title, content: `<p>${content}</p>` });
  }

  /**
   * Acquire a discipline on this actor, with Character gating.
   * @param {Item|object} itemOrData
   * @returns {Promise<Item[]|false>}
   */
  async _acquireDiscipline(itemOrData) {
    const isItem = itemOrData instanceof Item;
    const data = isItem
      ? itemOrData.toObject()
      : foundry.utils.deepClone(itemOrData);
    const sourceUuid = isItem
      ? itemOrData.uuid
      : data.system?.sourceUuid || data.uuid || '';

    delete data._id;
    delete data.folder;
    delete data.sort;
    delete data.ownership;
    foundry.utils.setProperty(data, 'type', 'discipline');
    foundry.utils.setProperty(data, 'system.level', 1);
    foundry.utils.setProperty(data, 'system.sourceUuid', sourceUuid);

    if (this.actor.type === 'character') {
      const prereqCheck = checkDisciplinePrerequisites(this.actor, {
        system: data.system,
      });
      if (!prereqCheck.ok) {
        const list = prereqCheck.missing
          .map((p) =>
            game.i18n.format('MOFAN.Discipline.PrereqEntry', {
              name: p.name,
              level: p.level,
            })
          )
          .join(', ');
        ui.notifications.warn(
          game.i18n.format('MOFAN.Discipline.PrereqFailed', { list })
        );
        return false;
      }

      const points = getDisciplinePoints(this.actor);
      if (!points || points.available < 1) {
        ui.notifications.warn(game.i18n.localize('MOFAN.Discipline.NoDP'));
        return false;
      }

      const confirmed = await this._confirm(
        game.i18n.localize('MOFAN.Discipline.SpendDPTitle'),
        game.i18n.format('MOFAN.Discipline.SpendDPContent', {
          name: data.name,
        })
      );
      if (!confirmed) return false;
    }

    const created = await this.actor.createEmbeddedDocuments('Item', [data]);
    const discipline = created[0];
    if (discipline) await syncActorDisciplineFeatures(this.actor, discipline);
    return created;
  }

  /**
   * Acquire a Species on this actor, replacing any existing one.
   * @param {Item|object} itemOrData
   * @returns {Promise<Item[]|false>}
   */
  async _acquireSpecies(itemOrData) {
    const isItem = itemOrData instanceof Item;
    const data = isItem
      ? itemOrData.toObject()
      : foundry.utils.deepClone(itemOrData);
    const sourceUuid = isItem
      ? itemOrData.uuid
      : data.system?.sourceUuid || data.uuid || '';

    delete data._id;
    delete data.folder;
    delete data.sort;
    delete data.ownership;
    foundry.utils.setProperty(data, 'type', 'species');
    foundry.utils.setProperty(data, 'system.sourceUuid', sourceUuid);

    const existing = getOwnedSpecies(this.actor);
    if (existing) {
      const confirmed = await this._confirm(
        game.i18n.localize('MOFAN.Actor.SpeciesReplaceTitle'),
        game.i18n.format('MOFAN.Actor.SpeciesReplaceContent', {
          old: existing.name,
          name: data.name,
        })
      );
      if (!confirmed) return false;
      await existing.delete();
    }

    const created = await this.actor.createEmbeddedDocuments('Item', [data]);
    const species = created[0];
    if (species) {
      await this.actor.update({ 'system.species': species.name });
      await syncActorSpeciesFeatures(this.actor, species);
    }
    return created;
  }

  /**
   * Change an owned discipline level by delta.
   * @param {Item} discipline
   * @param {number} delta
   */
  async _changeDisciplineLevel(discipline, delta) {
    const current = Number(discipline.system.level) || 0;
    const next = current + delta;
    if (next < 0) return;

    if (delta > 0 && this.actor.type === 'character') {
      const points = getDisciplinePoints(this.actor);
      if (!points || points.available < 1) {
        ui.notifications.warn(game.i18n.localize('MOFAN.Discipline.NoDP'));
        return;
      }
    }

    if (delta < 0 && this.actor.type === 'character') {
      const confirmed = await this._confirm(
        game.i18n.localize('MOFAN.Discipline.RefundDPTitle'),
        game.i18n.format('MOFAN.Discipline.RefundDPContent', {
          name: discipline.name,
        })
      );
      if (!confirmed) return;
    }

    await discipline.update({ 'system.level': next });
    const refreshed = this.actor.items.get(discipline.id);
    if (refreshed) await syncActorDisciplineFeatures(this.actor, refreshed);

    if (next === 0) {
      const remove = await this._confirm(
        game.i18n.localize('MOFAN.Discipline.DeleteAtZeroTitle'),
        game.i18n.format('MOFAN.Discipline.DeleteAtZeroContent', {
          name: discipline.name,
        })
      );
      if (remove) {
        const sourceUuid =
          refreshed?.system.sourceUuid ?? discipline.system.sourceUuid;
        await (refreshed ?? discipline).delete();
        if (sourceUuid) {
          await removeFeaturesForDiscipline(this.actor, sourceUuid);
        }
      }
    }
  }

  /***************
   *
   * Drag and Drop
   *
   ***************/

  /**
   * Define whether a user is able to begin a dragstart workflow for a given drag selector
   * @param {string} selector       The candidate HTML selector for dragging
   * @returns {boolean}             Can the current user drag this selector?
   * @protected
   */
  _canDragStart(selector) {
    // game.user fetches the current user
    return this.isEditable;
  }

  /**
   * Define whether a user is able to conclude a drag-and-drop workflow for a given drop selector
   * @param {string} selector       The candidate HTML selector for the drop target
   * @returns {boolean}             Can the current user drop on this selector?
   * @protected
   */
  _canDragDrop(selector) {
    // game.user fetches the current user
    return this.isEditable;
  }

  /**
   * Callback actions which occur at the beginning of a drag start workflow.
   * @param {DragEvent} event       The originating DragEvent
   * @protected
   */
  _onDragStart(event) {
    const docRow = event.currentTarget.closest('li');
    if ('link' in event.target.dataset) return;

    // Chained operation
    let dragData = this._getEmbeddedDocument(docRow)?.toDragData();

    if (!dragData) return;

    // Set data transfer
    event.dataTransfer.setData('text/plain', JSON.stringify(dragData));
  }

  /**
   * Callback actions which occur when a dragged element is over a drop target.
   * @param {DragEvent} event       The originating DragEvent
   * @protected
   */
  _onDragOver(event) {}

  /**
   * Callback actions which occur when a dragged element is dropped on a target.
   * @param {DragEvent} event       The originating DragEvent
   * @protected
   */
  async _onDrop(event) {
    const data = TextEditor.getDragEventData(event);
    const actor = this.actor;
    const allowed = Hooks.call('dropActorSheetData', actor, this, data);
    if (allowed === false) return;

    // Handle different data types
    switch (data.type) {
      case 'ActiveEffect':
        return this._onDropActiveEffect(event, data);
      case 'Actor':
        return this._onDropActor(event, data);
      case 'Item':
        return this._onDropItem(event, data);
      case 'Folder':
        return this._onDropFolder(event, data);
    }
  }

  /**
   * Handle the dropping of ActiveEffect data onto an Actor Sheet
   * @param {DragEvent} event                  The concluding DragEvent which contains drop data
   * @param {object} data                      The data transfer extracted from the event
   * @returns {Promise<ActiveEffect|boolean>}  The created ActiveEffect object or false if it couldn't be created.
   * @protected
   */
  async _onDropActiveEffect(event, data) {
    const aeCls = getDocumentClass('ActiveEffect');
    const effect = await aeCls.fromDropData(data);
    if (!this.actor.isOwner || !effect) return false;
    if (effect.target === this.actor)
      return this._onSortActiveEffect(event, effect);
    return aeCls.create(effect, { parent: this.actor });
  }

  /**
   * Handle a drop event for an existing embedded Active Effect to sort that Active Effect relative to its siblings
   *
   * @param {DragEvent} event
   * @param {ActiveEffect} effect
   */
  async _onSortActiveEffect(event, effect) {
    /** @type {HTMLElement} */
    const dropTarget = event.target.closest('[data-effect-id]');
    if (!dropTarget) return;
    const target = this._getEmbeddedDocument(dropTarget);

    // Don't sort on yourself
    if (effect.uuid === target.uuid) return;

    // Identify sibling items based on adjacent HTML elements
    const siblings = [];
    for (const el of dropTarget.parentElement.children) {
      const siblingId = el.dataset.effectId;
      const parentId = el.dataset.parentId;
      if (
        siblingId &&
        parentId &&
        (siblingId !== effect.id || parentId !== effect.parent.id)
      )
        siblings.push(this._getEmbeddedDocument(el));
    }

    // Perform the sort
    const sortUpdates = SortingHelpers.performIntegerSort(effect, {
      target,
      siblings,
    });

    // Split the updates up by parent document
    const directUpdates = [];

    const grandchildUpdateData = sortUpdates.reduce((items, u) => {
      const parentId = u.target.parent.id;
      const update = { _id: u.target.id, ...u.update };
      if (parentId === this.actor.id) {
        directUpdates.push(update);
        return items;
      }
      if (items[parentId]) items[parentId].push(update);
      else items[parentId] = [update];
      return items;
    }, {});

    // Effects-on-items updates
    for (const [itemId, updates] of Object.entries(grandchildUpdateData)) {
      await this.actor.items
        .get(itemId)
        .updateEmbeddedDocuments('ActiveEffect', updates);
    }

    // Update on the main actor
    return this.actor.updateEmbeddedDocuments('ActiveEffect', directUpdates);
  }

  /**
   * Handle dropping of an Actor data onto another Actor sheet
   * @param {DragEvent} event            The concluding DragEvent which contains drop data
   * @param {object} data                The data transfer extracted from the event
   * @returns {Promise<object|boolean>}  A data object which describes the result of the drop, or false if the drop was
   *                                     not permitted.
   * @protected
   */
  async _onDropActor(event, data) {
    if (!this.actor.isOwner) return false;
  }

  /* -------------------------------------------- */

  /**
   * Handle dropping of an item reference or item data onto an Actor Sheet
   * @param {DragEvent} event            The concluding DragEvent which contains drop data
   * @param {object} data                The data transfer extracted from the event
   * @returns {Promise<Item[]|boolean>}  The created or updated Item instances, or false if the drop was not permitted.
   * @protected
   */
  async _onDropItem(event, data) {
    if (!this.actor.isOwner) return false;
    const item = await Item.implementation.fromDropData(data);

    // Handle item sorting within the same Actor
    if (this.actor.uuid === item.parent?.uuid)
      return this._onSortItem(event, item);

    // Create the owned item
    return this._onDropItemCreate(item, event);
  }

  /**
   * Handle dropping of a Folder on an Actor Sheet.
   * The core sheet currently supports dropping a Folder of Items to create all items as owned items.
   * @param {DragEvent} event     The concluding DragEvent which contains drop data
   * @param {object} data         The data transfer extracted from the event
   * @returns {Promise<Item[]>}
   * @protected
   */
  async _onDropFolder(event, data) {
    if (!this.actor.isOwner) return [];
    const folder = await Folder.implementation.fromDropData(data);
    if (folder.type !== 'Item') return [];
    const droppedItemData = await Promise.all(
      folder.contents.map(async (item) => {
        if (!(item instanceof Item)) item = await fromUuid(item.uuid);
        return item;
      })
    );
    return this._onDropItemCreate(droppedItemData, event);
  }

  /**
   * Handle the final creation of dropped Item data on the Actor.
   * This method is factored out to allow downstream classes the opportunity to override item creation behavior.
   * @param {object[]|object} itemData      The item data requested for creation
   * @param {DragEvent} event               The concluding DragEvent which provided the drop data
   * @returns {Promise<Item[]>}
   * @private
   */
  async _onDropItemCreate(itemData, event) {
    const items = itemData instanceof Array ? itemData : [itemData];
    const created = [];

    for (const entry of items) {
      const type = entry.type ?? entry.system?.type;
      const isDiscipline =
        (entry instanceof Item && entry.type === 'discipline') ||
        type === 'discipline';

      if (isDiscipline) {
        const result = await this._acquireDiscipline(entry);
        if (result) created.push(...result);
        continue;
      }

      const isSpecies =
        (entry instanceof Item && entry.type === 'species') ||
        type === 'species';
      if (isSpecies) {
        const result = await this._acquireSpecies(entry);
        if (result) created.push(...result);
        continue;
      }

      const isInnateFeature =
        (entry instanceof Item && entry.type === 'innateFeature') ||
        type === 'innateFeature';
      if (isInnateFeature) continue;

      const data =
        entry instanceof Item
          ? entry.toObject()
          : foundry.utils.deepClone(entry);
      if (data.type === 'feature' && entry instanceof Item) {
        foundry.utils.setProperty(data, 'system.sourceUuid', entry.uuid);
      }
      delete data._id;
      const made = await this.actor.createEmbeddedDocuments('Item', [data]);
      created.push(...made);
    }

    return created;
  }

  /**
   * Handle a drop event for an existing embedded Item to sort that Item relative to its siblings
   * @param {Event} event
   * @param {Item} item
   * @private
   */
  _onSortItem(event, item) {
    // Get the drag source and drop target
    const items = this.actor.items;
    const dropTarget = event.target.closest('[data-item-id]');
    if (!dropTarget) return;
    const target = items.get(dropTarget.dataset.itemId);

    // Don't sort on yourself
    if (item.id === target.id) return;

    // Identify sibling items based on adjacent HTML elements
    const siblings = [];
    for (let el of dropTarget.parentElement.children) {
      const siblingId = el.dataset.itemId;
      if (siblingId && siblingId !== item.id)
        siblings.push(items.get(el.dataset.itemId));
    }

    // Perform the sort
    const sortUpdates = SortingHelpers.performIntegerSort(item, {
      target,
      siblings,
    });
    const updateData = sortUpdates.map((u) => {
      const update = u.update;
      update._id = u.target._id;
      return update;
    });

    // Perform the update
    return this.actor.updateEmbeddedDocuments('Item', updateData);
  }

  /** The following pieces set up drag handling and are unlikely to need modification  */

  /**
   * Returns an array of DragDrop instances
   * @type {DragDrop[]}
   */
  get dragDrop() {
    return this.#dragDrop;
  }

  // This is marked as private because there's no real need
  // for subclasses or external hooks to mess with it directly
  #dragDrop;

  /** Cached skills-column height used as part of the vertical resize minimum. */
  #skillsMinHeight = 0;

  /** Elements that already carry the right-click training listener. */
  #skillTrainingContextElements = new WeakSet();

  /** Stable handler reference so the listener can be attached per element. */
  #onSkillTrainingContextMenuBound = (event) =>
    this.#onSkillTrainingContextMenu(event);

  /**
   * Create drag-and-drop workflow handlers for this Application
   * @returns {DragDrop[]}     An array of DragDrop handlers
   * @private
   */
  #createDragDropHandlers() {
    return this.options.dragDrop.map((d) => {
      d.permissions = {
        dragstart: this._canDragStart.bind(this),
        drop: this._canDragDrop.bind(this),
      };
      d.callbacks = {
        dragstart: this._onDragStart.bind(this),
        dragover: this._onDragOver.bind(this),
        drop: this._onDrop.bind(this),
      };
      return new DragDrop(d);
    });
  }

  /********************
   *
   * Actor Override Handling
   *
   ********************/

  /**
   * Submit a document update based on the processed form data.
   * @param {SubmitEvent} event                   The originating form submission event
   * @param {HTMLFormElement} form                The form element that was submitted
   * @param {object} submitData                   Processed and validated form data to be used for a document update
   * @returns {Promise<void>}
   * @protected
   * @override
   */
  async _processSubmitData(event, form, submitData) {
    const overrides = foundry.utils.flattenObject(this.actor.overrides);
    for (let k of Object.keys(overrides)) delete submitData[k];
    await this.document.update(submitData);
  }

  /**
   * Disables inputs subject to active effects
   */
  #disableOverrides() {
    const flatOverrides = foundry.utils.flattenObject(this.actor.overrides);
    for (const override of Object.keys(flatOverrides)) {
      const input = this.element.querySelector(`[name="${override}"]`);
      if (input) {
        input.disabled = true;
      }
    }
  }
}
