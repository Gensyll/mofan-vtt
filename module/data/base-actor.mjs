export default class MofanActorBase extends foundry.abstract
  .TypeDataModel {
  static LOCALIZATION_PREFIXES = ["MOFAN.Actor.base"];

  static defineSchema() {
    const fields = foundry.data.fields;
    const requiredInteger = { required: true, nullable: false, integer: true };
    const schema = {};

    schema.health = new fields.SchemaField({
      value: new fields.NumberField({
        ...requiredInteger,
        initial: 10,
      }),
      max: new fields.NumberField({ ...requiredInteger, initial: 10 }),
      // Derived in MofanActor#prepareDerivedData and shown in the header breakdown.
      // Declared here so they are real fields: writing undeclared properties onto the
      // prepared instance kept them out of the schema, so a computation that never ran
      // was indistinguishable from a genuine zero.
      base: new fields.NumberField({ ...requiredInteger, initial: 0 }),
      speciesBonus: new fields.NumberField({ ...requiredInteger, initial: 0 }),
      fortitude: new fields.NumberField({ ...requiredInteger, initial: 0 }),
      disciplineBonus: new fields.NumberField({ ...requiredInteger, initial: 0 }),
    });
    schema.power = new fields.SchemaField({
      value: new fields.NumberField({ ...requiredInteger, initial: 5, min: 0 }),
      max: new fields.NumberField({ ...requiredInteger, initial: 5 }),
    });
    schema.movement = new fields.SchemaField({
      value: new fields.NumberField({
        ...requiredInteger,
        initial: 5,
        min: 0,
      }),
    });
    schema.species = new fields.StringField({
      required: true,
      blank: true,
      initial: '',
    });
    schema.biography = new fields.HTMLField();

    return schema;
  }
}
