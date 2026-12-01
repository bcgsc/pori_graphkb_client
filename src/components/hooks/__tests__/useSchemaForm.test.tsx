import { act, renderHook } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from 'react-query';
import {
  describe, expect, test, vi,
} from 'vitest';

import { AuthContext, AuthContextState } from '@/components/Auth';
import { FORM_VARIANT } from '@/components/util';

import { GeneralRecordType } from '../../types';
import useSchemaForm, { FormContextState } from '../useSchemaForm';

type Model = FormContextState['model'];
type Props = { model: Model; variant: FORM_VARIANT; initialValue?: Record<string, unknown> };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Form = Omit<FormContextState, 'content'> & { content: Record<string, any> };

const auth = {
  isAdmin: false, hasWriteAccess: true, user: { '@rid': '#1:1', name: 'user', groups: [] }, username: 'user',
} as unknown as AuthContextState;

const makeModel = (): Model => ({
  name: 'Mock',
  properties: {
    name: { name: 'name', type: 'string', default: 'abc' },
    slug: { name: 'slug', type: 'string', generateDefault: (record) => `slug-${record.name}` },
    start: { name: 'start', type: 'embedded', linkedClass: 'GenomicPosition' },
    other: { name: 'other', type: 'string' },
  },
});

const renderForm = (model: Model, variant: FORM_VARIANT, initialValue?: Record<string, unknown>) => {
  const queryClient = new QueryClient();

  return renderHook(
    ({ model: m, variant: v, initialValue: value }: Props): Form => useSchemaForm(m, value as GeneralRecordType | undefined, { variant: v }),
    {
      initialProps: { model, variant, initialValue },
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>
          <AuthContext.Provider value={auth}>{children}</AuthContext.Provider>
        </QueryClientProvider>
      ),
    },
  );
};

type Rendered = ReturnType<typeof renderForm>;

const update = ({ result }: Rendered, updates: Record<string, unknown>) => {
  act(() => result.current.update(updates));
  return result.current;
};

describe('useSchemaForm', () => {
  describe('initial state', () => {
    test('applies defaults, generated defaults and empty embedded records for new forms', () => {
      const state = renderForm(makeModel(), FORM_VARIANT.NEW).result.current;

      expect(state.content).toEqual({
        name: 'abc',
        slug: 'slug-abc',
        start: { '@class': 'GenomicPosition' },
        other: undefined,
      });
      expect(state.variant).toBe(FORM_VARIANT.NEW);
      expect(state.isDirty).toBe(false);
    });

    test('keeps provided values instead of defaults', () => {
      const state = renderForm(makeModel(), FORM_VARIANT.NEW, { name: 'given' }).result.current;

      expect(state.content.name).toBe('given');
      expect(state.content.slug).toBe('slug-given');
    });

    test('replaces null with the default only for non-nullable properties', () => {
      const model = makeModel();
      model.properties.other.nullable = true;
      model.properties.other.default = 'fallback';
      const state = renderForm(model, FORM_VARIANT.NEW, { name: null, other: null }).result.current;

      expect(state.content.name).toBe('abc');
      expect(state.content.other).toBeNull();
    });

    test('does not default read-only or generated properties', () => {
      const model = makeModel();
      model.properties.name.readOnly = true;
      model.properties.slug.generated = true;
      const state = renderForm(model, FORM_VARIANT.NEW).result.current;

      expect(state.content.name).toBeUndefined();
      expect(state.content.slug).toBeUndefined();
    });

    test('does not apply defaults for edit forms and marks them dirty', () => {
      const state = renderForm(makeModel(), FORM_VARIANT.EDIT, { other: 'value' }).result.current;

      expect(state.content.name).toBeUndefined();
      expect(state.content.other).toBe('value');
      expect(state.isDirty).toBe(true);
    });

    test('view form keeps the initial value as is and skips validation', () => {
      const model = makeModel();
      model.properties.other.mandatory = true;
      const initialValue = { start: { '@class': 'GenomicPosition', pos: 1, bogus: true } };
      const state = renderForm(model, FORM_VARIANT.VIEW, initialValue).result.current;

      expect(state.content).toEqual(initialValue);
      expect(state.validation).toEqual({ valid: true, properties: {}, message: '' });
    });

    test('uses an empty record when there is no initial value', () => {
      expect(renderForm(makeModel(), FORM_VARIANT.VIEW).result.current.content).toEqual({});
    });

    test('filters invalid properties from an initial embedded value', () => {
      const state = renderForm(makeModel(), FORM_VARIANT.EDIT, {
        start: { '@class': 'GenomicPosition', pos: 1, bogus: true },
      }).result.current;

      expect(state.content.start).toEqual({ '@class': 'GenomicPosition', pos: 1 });
    });

    test('validates the content', () => {
      const model = makeModel();
      model.properties.other.mandatory = true;
      const state = renderForm(model, FORM_VARIANT.NEW).result.current;

      expect(state.validation.valid).toBe(false);
      expect(state.validation.properties?.other).toMatchObject({ valid: false, message: 'Required Value' });
      expect(state.validation.properties?.name).toMatchObject({ valid: true });
    });

    test('is valid when all mandatory values are present', () => {
      const model = makeModel();
      model.properties.start.nullable = true;
      model.properties.other.mandatory = true;
      const state = renderForm(model, FORM_VARIANT.NEW, { other: 'value' }).result.current;

      expect(state.validation.valid).toBe(true);
    });
  });

  describe('reset on prop change', () => {
    test('resets previous content, dirty flag and validation', () => {
      const model = makeModel();
      model.properties.other.mandatory = true;
      const form = renderForm(model, FORM_VARIANT.NEW);
      update(form, { other: 'changed' });

      expect(form.result.current.isDirty).toBe(true);

      form.rerender({ model, variant: FORM_VARIANT.VIEW, initialValue: { other: 'fresh' } });
      const state = form.result.current;

      expect(state.content).toEqual({ other: 'fresh' });
      expect(state.isDirty).toBe(false);
      expect(state.validation).toEqual({ valid: true, properties: {}, message: '' });
    });
  });

  describe('setDirty', () => {
    test('marks the form dirty without changing content', () => {
      const form = renderForm(makeModel(), FORM_VARIANT.NEW);
      const initial = form.result.current;
      act(() => initial.setDirty(true));
      const state = form.result.current;

      expect(state.isDirty).toBe(true);
      expect(state.content).toEqual(initial.content);
    });
  });

  describe('update', () => {
    test('sets the values and marks the form dirty', () => {
      const state = update(renderForm(makeModel(), FORM_VARIANT.NEW), { name: 'one', other: 'two' });

      expect(state.content).toMatchObject({ name: 'one', other: 'two' });
      expect(state.isDirty).toBe(true);
    });

    test('revalidates the updated values', () => {
      const model = makeModel();
      model.properties.start.nullable = true;
      model.properties.other.mandatory = true;
      const form = renderForm(model, FORM_VARIANT.NEW);

      expect(form.result.current.validation.valid).toBe(false);

      const filled = update(form, { other: 'value' });

      expect(filled.validation.valid).toBe(true);
      expect(filled.validation.properties?.other.valid).toBe(true);
      expect(update(form, { other: '' }).validation.valid).toBe(false);
    });

    test('dotted paths update a property of an embedded record', () => {
      const state = update(renderForm(makeModel(), FORM_VARIANT.NEW), { 'start.pos': 5 });

      expect(state.content.start).toEqual({ '@class': 'GenomicPosition', pos: 5 });
    });

    test('dotted paths create a missing embedded record with the linked class', () => {
      const model = makeModel();
      const state = update(renderForm(model, FORM_VARIANT.EDIT, {}), { 'start.pos': 5 });

      expect(state.content.start).toEqual({ '@class': 'GenomicPosition', pos: 5 });
    });

    test('rebuilds displayNameTemplate when a template input changes', () => {
      const generateDefault = vi.fn((record) => `template-${record.subject}`);
      const model: Model = {
        name: 'Mock',
        properties: {
          subject: { name: 'subject', type: 'string' },
          displayNameTemplate: { name: 'displayNameTemplate', type: 'string', generateDefault },
        },
      };
      const state = update(renderForm(model, FORM_VARIANT.EDIT, { subject: 'a', displayNameTemplate: 'old' }), { subject: 'b' });

      expect(state.content.displayNameTemplate).toBe('template-b');
      expect(generateDefault).toHaveBeenCalledWith({ subject: 'b' });
    });

    test('leaves displayNameTemplate alone when it was not already set', () => {
      const generateDefault = vi.fn(() => 'generated');
      const model: Model = {
        name: 'Mock',
        properties: {
          subject: { name: 'subject', type: 'string' },
          displayNameTemplate: { name: 'displayNameTemplate', type: 'string', generateDefault },
        },
      };
      const state = update(renderForm(model, FORM_VARIANT.EDIT, { subject: 'a' }), { subject: 'b' });

      expect(state.content.displayNameTemplate).toBeUndefined();
      expect(generateDefault).not.toHaveBeenCalled();
    });

    describe('embedded value filtering', () => {
      test('removes properties which do not belong to the embedded class', () => {
        const state = update(renderForm(makeModel(), FORM_VARIANT.NEW), {
          start: { '@class': 'GenomicPosition', pos: 1, bogus: true },
        });

        expect(state.content.start).toEqual({ '@class': 'GenomicPosition', pos: 1 });
      });

      test('falls back to the linked class when the given class does not inherit from it', () => {
        const state = update(renderForm(makeModel(), FORM_VARIANT.NEW), {
          start: { '@class': 'Statement', bogus: true },
        });

        expect(state.content.start['@class']).toBe('GenomicPosition');
        expect(state.content.start.bogus).toBeUndefined();
      });

      test('keeps a subclass of the linked class', () => {
        const model = makeModel();
        model.properties.start.linkedClass = 'Position';
        const state = update(renderForm(model, FORM_VARIANT.NEW), {
          start: { '@class': 'GenomicPosition', pos: 1, bogus: true },
        });

        expect(state.content.start).toEqual({ '@class': 'GenomicPosition', pos: 1 });
      });
    });
  });

  describe('conditional properties', () => {
    const conditionalModel = (): Model => ({
      name: 'Mock',
      properties: {
        kind: { name: 'kind', type: 'string' },
        detail: { name: 'detail', type: 'string' },
      },
      conditional: (properties, form) => {
        if (form.content.kind === 'special') {
          properties.detail.mandatory = true;
        }
      },
    });

    test('applies the overrides to the model and validation when the condition is met', () => {
      const form = renderForm(conditionalModel(), FORM_VARIANT.NEW);
      const initial = form.result.current;

      expect(initial.model.properties.detail.mandatory).toBeUndefined();
      expect(initial.validation.valid).toBe(true);

      const special = update(form, { kind: 'special' });

      expect(special.model.properties.detail.mandatory).toBe(true);
      expect(special.validation.valid).toBe(false);
      expect(special.validation.properties?.detail.message).toBe('Required Value');
    });

    test('removes the overrides again when the condition stops being met', () => {
      const form = renderForm(conditionalModel(), FORM_VARIANT.NEW);
      update(form, { kind: 'special' });
      const ordinary = update(form, { kind: 'ordinary' });

      expect(ordinary.model.properties.detail.mandatory).toBeUndefined();
      expect(ordinary.validation.valid).toBe(true);
    });

    test('does not mutate the original model when updating', () => {
      const model = conditionalModel();
      const originalProperties = model.properties;
      update(renderForm(model, FORM_VARIANT.NEW), { kind: 'special' });

      expect(model.properties).toBe(originalProperties);
      expect(model.properties.detail.mandatory).toBeUndefined();
    });

    test('does not mutate the new model when resetting from a different model', () => {
      const first = conditionalModel();
      const second = conditionalModel();
      const originalProperties = second.properties;
      const form = renderForm(first, FORM_VARIANT.NEW, { kind: 'special' });
      form.rerender({ model: second, variant: FORM_VARIANT.NEW, initialValue: { kind: 'special' } });

      expect(second.properties).toBe(originalProperties);
      expect(second.properties.detail.mandatory).toBeUndefined();
    });
  });
});
