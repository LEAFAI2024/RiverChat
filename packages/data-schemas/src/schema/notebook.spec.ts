import { Mongoose, Types } from 'mongoose';
import notebookSchema from './notebook';

const model = new Mongoose().model('NotebookSchemaValidation', notebookSchema);
const note = {
  id: 'schema-validation-note',
  user: new Types.ObjectId(),
  kind: 'note',
  title: 'Schema validation',
  content: 'Offline validation only.',
  source: { kind: 'manual', reference: 'schema-validation' },
  archived: false,
};

describe('notebook schema without a database connection', () => {
  it('preserves optional categories without manufacturing a default', () => {
    const uncategorized = new model(note);
    expect(uncategorized.validateSync()).toBeUndefined();
    expect(uncategorized.categoryPath).toBeUndefined();
    const categorized = new model({ ...note, categoryPath: ['Work', 'Notes'] });
    expect(categorized.validateSync()).toBeUndefined();
    expect([...categorized.categoryPath!]).toEqual(['Work', 'Notes']);
  });

  it.each(['title', 'content'])('rejects missing and blank %s', (field) => {
    for (const value of [undefined, '', '   ']) {
      const row = new model({ ...note, [field]: value });
      expect(row.validateSync()?.errors[field]).toBeDefined();
    }
  });

  it('rejects a blank provenance reference and invalid current or historical categories', () => {
    const provenance = new model({ ...note, source: { ...note.source, reference: '   ' } });
    expect(provenance.validateSync()?.errors['source.reference']).toBeDefined();
    const current = new model({ ...note, categoryPath: [''] });
    expect(current.validateSync()?.errors.categoryPath).toBeDefined();
    const historical = new model({
      ...note,
      history: [
        {
          title: note.title,
          content: note.content,
          archived: note.archived,
          categoryPath: [''],
          revision: 0,
          changedAt: new Date(),
        },
      ],
    });
    expect(historical.validateSync()?.errors['history.0.categoryPath']).toBeDefined();
  });

  it('preserves valid legacy category whitespace for current and historical records', () => {
    const current = new model({ ...note, categoryPath: [' Work '] });
    expect(current.validateSync()).toBeUndefined();
    expect([...current.categoryPath!]).toEqual([' Work ']);

    const historical = new model({
      ...note,
      history: [
        {
          title: note.title,
          content: note.content,
          archived: note.archived,
          categoryPath: ['Work', ' Notes '],
          revision: 0,
          changedAt: new Date(),
        },
      ],
    });
    expect(historical.validateSync()).toBeUndefined();
    expect([...historical.history[0].categoryPath!]).toEqual(['Work', ' Notes ']);
  });

  it('rejects category paths that remain invalid after trimming', () => {
    const current = new model({ ...note, categoryPath: [' A/B '] });
    expect(current.validateSync()?.errors.categoryPath).toBeDefined();

    const historical = new model({
      ...note,
      history: [
        {
          title: note.title,
          content: note.content,
          archived: note.archived,
          categoryPath: [' '.repeat(2)],
          revision: 0,
          changedAt: new Date(),
        },
      ],
    });
    expect(historical.validateSync()?.errors['history.0.categoryPath']).toBeDefined();
  });

  it('preserves legacy history values without applying new-record limits retroactively', () => {
    const legacyHistory = new model({
      ...note,
      history: [
        {
          title: 't'.repeat(257),
          content: 'c'.repeat(50001),
          archived: note.archived,
          revision: -1,
          changedAt: new Date(),
        },
      ],
    });
    expect(legacyHistory.validateSync()).toBeUndefined();
    expect(legacyHistory.history[0].title).toHaveLength(257);
    expect(legacyHistory.history[0].content).toHaveLength(50001);
    expect(legacyHistory.history[0].revision).toBe(-1);
  });
});
