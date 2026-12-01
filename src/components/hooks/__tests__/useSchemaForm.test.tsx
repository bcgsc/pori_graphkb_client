import {
  act, renderHook, waitFor,
} from '@testing-library/react';
import { omit } from 'lodash';
import React from 'react';
import { QueryClient, QueryClientProvider } from 'react-query';
import {
  afterEach, describe, expect, test, vi,
} from 'vitest';

import { AuthContext, AuthContextState } from '@/components/Auth';
import { FORM_VARIANT } from '@/components/util';
import api from '@/services/api';

import { GeneralRecordType } from '../../types';
import useSchemaForm, { FormContextState, shouldHideField } from '../useSchemaForm';

const snackbar = vi.hoisted(() => ({ enqueueSnackbar: vi.fn(), closeSnackbar: vi.fn() }));

vi.mock('notistack', async (importOriginal) => ({
  ...(await importOriginal<typeof import('notistack')>()),
  useSnackbar: () => snackbar,
}));

type Model = FormContextState['model'];
type Options = Omit<NonNullable<Parameters<typeof useSchemaForm>[2]>, 'variant'>;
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

const renderForm = (model: Model, variant: FORM_VARIANT, initialValue?: Record<string, unknown>, options: Options = {}) => {
  const queryClient = new QueryClient();

  return Object.assign(renderHook(
    ({ model: m, variant: v, initialValue: value }: Props): Form => useSchemaForm(m, value as GeneralRecordType | undefined, { ...options, variant: v }),
    {
      initialProps: { model, variant, initialValue },
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>
          <AuthContext.Provider value={auth}>{children}</AuthContext.Provider>
        </QueryClientProvider>
      ),
    },
  ), { queryClient });
};

type Rendered = ReturnType<typeof renderForm>;

const update = ({ result }: Rendered, updates: Record<string, unknown>) => {
  act(() => result.current.update(updates));
  return result.current;
};

describe('useSchemaForm', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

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
      const start = { '@class': 'GenomicPosition', pos: 1, bogus: true };
      const state = renderForm(makeModel(), FORM_VARIANT.EDIT, { start }).result.current;

      expect(state.content.start).toEqual(omit(start, 'bogus'));
    });

    test('validates the content', () => {
      const model = makeModel();
      model.properties.other.mandatory = true;
      const state = renderForm(model, FORM_VARIANT.NEW).result.current;

      expect(state.validation.valid).toBe(false);
      expect(state.validation.properties?.other).toMatchObject({ valid: false, message: 'Required Value' });
      expect(state.validation.properties?.name).toMatchObject({ valid: true });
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
    test('replace clears the previous content before applying the updates', () => {
      const form = renderForm(makeModel(), FORM_VARIANT.EDIT, { name: 'a', other: 'b' });
      act(() => form.result.current.update({ other: 'c' }, { replace: true }));

      expect(form.result.current.content).toEqual({ other: 'c' });
    });

    test.each([
      ['update', (form: Form) => form.update({ other: 'value' })],
      ['updateField', (form: Form) => form.updateField('other', 'value')],
      ['updateFieldEvent', (form: Form) => form.updateFieldEvent({ target: { name: 'other', value: 'value' } })],
    ])('%s sets the value and marks the form dirty', (_, change) => {
      const form = renderForm(makeModel(), FORM_VARIANT.NEW);
      act(() => change(form.result.current));

      expect(form.result.current.content.other).toBe('value');
      expect(form.result.current.isDirty).toBe(true);
    });

    test('updateFieldEvent falls back to the name attribute of the target', () => {
      const form = renderForm(makeModel(), FORM_VARIANT.NEW);
      const target = { name: '', value: 'value', getAttribute: (attr: string) => (attr === 'name' ? 'other' : null) };
      act(() => form.result.current.updateFieldEvent({ target }));

      expect(form.result.current.content.other).toBe('value');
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

    test.each([
      ['an existing', FORM_VARIANT.NEW],
      ['a missing', FORM_VARIANT.EDIT],
    ])('dotted paths update %s embedded record', (_, variant) => {
      const state = update(renderForm(makeModel(), variant, {}), { 'start.pos': 5 });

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
        const start = { '@class': 'GenomicPosition', pos: 1, bogus: true };
        const state = update(renderForm(makeModel(), FORM_VARIANT.NEW), { start });

        expect(state.content.start).toEqual(omit(start, 'bogus'));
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
        const start = { '@class': 'GenomicPosition', pos: 1, bogus: true };
        const state = update(renderForm(model, FORM_VARIANT.NEW), { start });

        expect(state.content.start).toEqual(omit(start, 'bogus'));
      });

      test('allows clearing an embedded record', () => {
        const state = update(renderForm(makeModel(), FORM_VARIANT.NEW), { start: null });

        expect(state.content.start).toBeNull();
      });

      test('leaves the value alone when the resolved class is abstract', () => {
        const model = makeModel();
        model.properties.start.linkedClass = 'Position';
        const state = update(renderForm(model, FORM_VARIANT.NEW), { start: { pos: 1, bogus: true } });

        expect(state.content.start).toEqual({ pos: 1, bogus: true });
      });
    });
  });

  describe('additionalValidationFn', () => {
    test('makes the form invalid and sets the message when it returns an error', () => {
      const additionalValidationFn = vi.fn((content) => (content.other === 'bad' ? 'other is bad' : ''));
      const model = makeModel();
      model.properties.start.nullable = true;
      const form = renderForm(model, FORM_VARIANT.NEW, { other: 'ok' }, { additionalValidationFn });

      expect(form.result.current.validation).toMatchObject({ valid: true, message: '' });

      const state = update(form, { other: 'bad' });

      expect(state.validation).toMatchObject({ valid: false, message: 'other is bad' });
      expect(additionalValidationFn).toHaveBeenLastCalledWith(state.content);
    });
  });

  describe('actions', () => {
    const actionModel = (name = 'Mock', routeName = '/mocks'): Model => ({
      name,
      routeName,
      properties: { name: { name: 'name', type: 'string' } },
    });
    const created = { '@rid': '#1:2', name: 'n' };

    test('submit creates new records with a cleaned payload', async () => {
      const post = vi.spyOn(api, 'post').mockResolvedValue(created);
      const onActionSuccess = vi.fn();
      const form = renderForm(actionModel(), FORM_VARIANT.NEW, {
        name: 'n',
        skipped: undefined,
        out_ImpliedBy: [{ '@rid': '#9:9' }],
        in_ImpliedBy: [{ '@rid': '#9:8' }],
        link: { '@rid': '#3:4', name: 'linked' },
        links: [{ '@rid': '#5:6' }, { nested: { '@rid': '#7:8' } }, 'raw'],
        embedded: { pos: 1 },
        empty: null,
      }, { onActionSuccess });

      act(() => form.result.current.action.submit());

      await waitFor(() => expect(onActionSuccess).toHaveBeenCalledWith(created));
      expect(post).toHaveBeenCalledWith('/mocks', {
        '@class': 'Mock',
        name: 'n',
        link: '#3:4',
        links: ['#5:6', { nested: '#7:8' }, 'raw'],
        embedded: { pos: 1 },
        empty: null,
      });
      expect(snackbar.enqueueSnackbar).toHaveBeenCalledWith('Successfully created the record #1:2', { variant: 'success' });
    });

    test('submit adds an initial review to new statements', async () => {
      const post = vi.spyOn(api, 'post').mockResolvedValue(created);
      const form = renderForm(actionModel('Statement', '/statements'), FORM_VARIANT.NEW, { name: 'n' });

      act(() => form.result.current.action.submit());

      await waitFor(() => expect(post).toHaveBeenCalled());
      expect(post).toHaveBeenCalledWith('/statements', {
        '@class': 'Statement',
        name: 'n',
        reviewStatus: 'initial',
        reviews: [{ status: 'initial', comment: '', createdBy: '#1:1' }],
      });
    });

    test('submit keeps existing reviews and review status on new statements', async () => {
      const post = vi.spyOn(api, 'post').mockResolvedValue(created);
      const reviews = [{ status: 'passed', comment: 'ok' }];
      const form = renderForm(actionModel('Statement', '/statements'), FORM_VARIANT.NEW, { reviewStatus: 'passed', reviews });

      act(() => form.result.current.action.submit());

      await waitFor(() => expect(post).toHaveBeenCalled());
      expect(post.mock.calls[0][1]).toMatchObject({ reviewStatus: 'passed', reviews });
    });

    test('submit patches existing records without the display name', async () => {
      const patch = vi.spyOn(api, 'patch').mockResolvedValue(created);
      const record = {
        '@class': 'Mock', '@rid': '#1:2', displayName: 'display', name: 'n',
      };
      const form = renderForm(actionModel(), FORM_VARIANT.EDIT, record);

      act(() => form.result.current.action.submit());

      await waitFor(() => expect(snackbar.enqueueSnackbar).toHaveBeenCalledWith('Successfully updated the record #1:2', { variant: 'success' }));
      expect(patch).toHaveBeenCalledWith('/mocks/1:2', omit(record, 'displayName'));
    });

    test('submit does not send the request when the form has errors', () => {
      vi.spyOn(console, 'error').mockImplementation(() => {}); // prevent logging during test run
      const post = vi.spyOn(api, 'post');
      const model = actionModel();
      model.properties.name.mandatory = true;
      const form = renderForm(model, FORM_VARIANT.NEW);

      act(() => form.result.current.action.submit());

      expect(post).not.toHaveBeenCalled();
      expect(form.result.current.isDirty).toBe(true);
      expect(snackbar.enqueueSnackbar).toHaveBeenCalledWith(
        'There are errors in the form which must be resolved before it can be submitted.',
        { variant: 'error' },
      );
    });

    test('delete removes the record', async () => {
      const del = vi.spyOn(api, 'delete').mockResolvedValue(created);
      const onActionSuccess = vi.fn();
      const form = renderForm(actionModel(), FORM_VARIANT.VIEW, { '@rid': '#1:2' }, { onActionSuccess });

      act(() => form.result.current.action.delete());

      await waitFor(() => expect(onActionSuccess).toHaveBeenCalledWith(created));
      expect(del).toHaveBeenCalledWith('/mocks/1:2');
      expect(snackbar.enqueueSnackbar).toHaveBeenCalledWith('Successfully deleted the record #1:2', { variant: 'success' });
    });

    test.each([
      [FORM_VARIANT.NEW, true],
      [FORM_VARIANT.VIEW, false],
    ])('while in progress a %s form disabled is %s', async (variant, disabled) => {
      vi.spyOn(api, 'post').mockReturnValue(new Promise(() => {}));
      vi.spyOn(api, 'delete').mockReturnValue(new Promise(() => {}));
      const form = renderForm(actionModel(), variant, { '@rid': '#1:2' });

      expect(form.result.current.disabled).toBe(false);

      act(() => (variant === FORM_VARIANT.NEW ? form.result.current.action.submit() : form.result.current.action.delete()));

      await waitFor(() => expect(form.result.current.action.inProgress).toBe(true));
      expect(form.result.current.disabled).toBe(disabled);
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

describe('shouldHideField', () => {
  type Prop = Parameters<typeof shouldHideField>[1];
  const prop = (overrides: Partial<Prop> = {}) => ({ name: 'prop', type: 'string', ...overrides }) as Prop;

  test.each([true, false])('uses the explicit hide flag (%s) when set', (hide) => {
    expect(shouldHideField(FORM_VARIANT.VIEW, prop({ hide, generated: true }), '')).toBe(hide);
  });

  test.each([
    [FORM_VARIANT.NEW, true, 'value', true],
    [FORM_VARIANT.NEW, false, '', false],
    [FORM_VARIANT.EDIT, true, '', true],
    [FORM_VARIANT.EDIT, true, null, true],
    [FORM_VARIANT.EDIT, true, 'value', false],
    [FORM_VARIANT.EDIT, false, undefined, false],
    [FORM_VARIANT.VIEW, false, undefined, true],
    [FORM_VARIANT.VIEW, false, 'value', false],
  ])('%s form with generated=%s and value=%s is hidden: %s', (variant, generated, value, expected) => {
    expect(Boolean(shouldHideField(variant, prop({ generated }), value))).toBe(expected);
  });
});
