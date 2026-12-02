import MofanFeatureBase from './base-item-feature.mjs';

export default class MofanFeature extends MofanFeatureBase {
  static LOCALIZATION_PREFIXES = [
    ...super.LOCALIZATION_PREFIXES,
  ];

  /** @type {string[]} */
  static SHEET_PARTS = ['attributesFeature', 'effects'];

  static defineSchema() {
    const fields = foundry.data.fields;
    const schema = super.defineSchema();

    schema.parentDiscipline = new fields.StringField({
      required: true,
      blank: true,
      initial: '',
    });

    // Marks a world Item as an intentional addition to a discipline that already has
    // compendium features. Without it, world copies of published features would sync
    // onto actors as duplicates. See findFeaturesForDiscipline().
    schema.homebrew = new fields.BooleanField({ initial: false });

    schema.unlockLevel = new fields.NumberField({
      required: true,
      nullable: false,
      integer: true,
      initial: 1,
      min: 1,
    });

    return schema;
  }
}
