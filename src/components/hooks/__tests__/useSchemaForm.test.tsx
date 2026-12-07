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
import schema from '@/services/schema';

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
    type DefaultCase = [string, Model['properties'][string], unknown, unknown];
    const defaultCases: DefaultCase[] = [
      ['uses the default when the value is undefined', {
        name: 'field', type: 'string', mandatory: true, default: 'abc',
      }, undefined, 'abc'],
      ['uses the default when the value is null', {
        name: 'field', type: 'string', mandatory: true, nullable: false, default: 'abc',
      }, null, 'abc'],
      ['generates a default when the value is undefined', {
        name: 'field', type: 'string', mandatory: true, generateDefault: () => 'generated',
      }, undefined, 'generated'],
      ['leaves an optional field without a default', {
        name: 'field', type: 'string', default: 'abc',
      }, undefined, undefined],
      ['preserves null in an optional field with a default', {
        name: 'field', type: 'string', default: 'abc',
      }, null, null],
      ['does not generate a default for an optional field', {
        name: 'field', type: 'string', generateDefault: () => 'generated',
      }, undefined, undefined],
      ['leaves an optional embedded field empty', {
        name: 'field', type: 'embedded', linkedClass: 'GenomicPosition', nullable: false,
      }, undefined, undefined],
      ['does not generate a default for an optional embedded field', {
        name: 'field', type: 'embedded', linkedClass: 'GenomicPosition', generateDefault: () => ({ '@class': 'GenomicPosition' }),
      }, undefined, undefined],
      ['initializes a mandatory embedded field', {
        name: 'field', type: 'embedded', linkedClass: 'GenomicPosition', mandatory: true,
      }, undefined, { '@class': 'GenomicPosition' }],
      ['generates a default for a mandatory embedded field', {
        name: 'field', type: 'embedded', linkedClass: 'Position', mandatory: true, generateDefault: () => ({ '@class': 'GenomicPosition' }),
      }, undefined, { '@class': 'GenomicPosition' }],
      ['keeps an empty string instead of generating an embedded default', {
        name: 'field', type: 'embedded', linkedClass: 'Position', mandatory: true, generateDefault: () => ({ '@class': 'GenomicPosition' }),
      }, '', ''],
      ['keeps a provided value instead of using the default', {
        name: 'field', type: 'string', mandatory: true, default: 'abc',
      }, 'given', 'given'],
      ['does not generate a default for a read-only field', {
        name: 'field', type: 'string', mandatory: true, readOnly: true, generateDefault: () => 'generated',
      }, undefined, undefined],
    ];

    test.each(defaultCases)('%s', (_, property, initialValue, expected) => {
      const properties = { [property.name]: property };
      const initialRecord = initialValue === undefined ? undefined : { [property.name]: initialValue };
      const state = renderForm({ name: 'Mock', properties }, FORM_VARIANT.NEW, initialRecord).result.current;

      expect(state.content[property.name]).toStrictEqual(expected);
      expect(state.variant).toBe(FORM_VARIANT.NEW);
      expect(state.isDirty).toBe(false);
    });

    test('generates a default from another defaulted field', () => {
      const model = makeModel();
      model.properties.name.mandatory = true;
      model.properties.slug.mandatory = true;
      const state = renderForm(model, FORM_VARIANT.NEW).result.current;

      expect(state.content.name).toBe('abc');
      expect(state.content.slug).toBe('slug-abc');
    });

    test.each([FORM_VARIANT.NEW, FORM_VARIANT.EDIT])('generates the optional display name template in a %s statement form', (variant) => {
      const form = renderForm(schema.get('Statement'), variant);
      const state = form.result.current;

      expect(state.content.displayNameTemplate).toEqual(expect.any(String));
      expect(state.content.displayNameTemplate).not.toBe('');
      expect(update(form, { displayNameTemplate: null }).content.displayNameTemplate).toBe(state.content.displayNameTemplate);
      expect(update(form, { displayNameTemplate: '' }).content.displayNameTemplate).toBe(state.content.displayNameTemplate);
    });

    test('applies mandatory defaults for edit forms and marks them dirty', () => {
      const model = makeModel();
      model.properties.name.mandatory = true;
      model.properties.slug.mandatory = true;
      const state = renderForm(model, FORM_VARIANT.EDIT, { other: 'value' }).result.current;

      expect(state.content.name).toBe('abc');
      expect(state.content.slug).toBe('slug-abc');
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

    test('does not generate defaults or validate a view form', () => {
      const generateDefault = vi.fn(() => 'generated');
      const generateEmbeddedDefault = vi.fn(() => ({ '@class': 'GenomicPosition' }));
      const validateValue = vi.spyOn(schema, 'validateValue');
      const model: Model = {
        name: 'Statement',
        properties: {
          subject: { name: 'subject', type: 'string', mandatory: true },
          displayNameTemplate: { name: 'displayNameTemplate', type: 'string', generateDefault },
          required: {
            name: 'required', type: 'string', mandatory: true, generateDefault,
          },
          start: {
            name: 'start', type: 'embedded', linkedClass: 'Position', generateDefault: generateEmbeddedDefault,
          },
        },
      };
      const form = renderForm(model, FORM_VARIANT.VIEW, { displayNameTemplate: 'old' });
      act(() => form.result.current.setDirty(true));

      expect(generateDefault).not.toHaveBeenCalled();
      expect(generateEmbeddedDefault).not.toHaveBeenCalled();
      expect(validateValue).not.toHaveBeenCalled();
      expect(form.result.current.content.displayNameTemplate).toBe('old');
      expect(form.result.current.validation).toEqual({ valid: true, properties: {}, message: '' });
    });

    test('uses an empty record when there is no initial value', () => {
      expect(renderForm(makeModel(), FORM_VARIANT.VIEW).result.current.content).toEqual({});
    });

    test('filters invalid properties from an initial embedded value', () => {
      const start = { '@class': 'GenomicPosition', pos: 1, bogus: true };
      const state = renderForm(makeModel(), FORM_VARIANT.EDIT, { start }).result.current;

      expect(state.content.start).toEqual(omit(start, 'bogus'));
      expect(start).toEqual({ '@class': 'GenomicPosition', pos: 1, bogus: true });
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
      update(form, { other: '' });

      expect(form.result.current.isDirty).toBe(true);
      expect(form.result.current.validation.valid).toBe(false);
      expect(form.result.current.validation.properties?.other.message).toBe('Required Value');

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
      expect(initial.isDirty).toBe(false);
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
      expect(form.result.current.isDirty).toBe(false);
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
      model.properties.other.mandatory = true;
      const form = renderForm(model, FORM_VARIANT.NEW);

      expect(form.result.current.validation.valid).toBe(false);

      const filled = update(form, { other: 'value' });

      expect(filled.validation.valid).toBe(true);
      expect(filled.validation.properties?.other.valid).toBe(true);
      expect(update(form, { other: '' }).validation.valid).toBe(false);
    });

    test('dotted paths update an existing embedded record without losing other properties', () => {
      const model = makeModel();
      model.properties.start.linkedClass = 'Position';
      model.properties.start.generateDefault = () => ({ '@class': 'GenomicPosition' });
      const form = renderForm(model, FORM_VARIANT.NEW, { start: { '@class': 'ProteinPosition', pos: 1, refAA: 'D' } });

      expect(form.result.current.content.start).toEqual({ '@class': 'ProteinPosition', pos: 1, refAA: 'D' });
      expect(update(form, { 'start.pos': 5 }).content.start).toEqual({ '@class': 'ProteinPosition', pos: 5, refAA: 'D' });
    });

    test('dotted paths create a missing embedded record', () => {
      const form = renderForm(makeModel(), FORM_VARIANT.EDIT, {});

      expect(form.result.current.content.start).toBeUndefined();
      expect(update(form, { 'start.pos': 5 }).content.start).toEqual({ '@class': 'GenomicPosition', pos: 5 });
    });

    test('dotted paths use a copy of the embedded default', () => {
      const model = makeModel();
      const defaultValue = { '@class': 'ProteinPosition', refAA: 'D' };
      model.properties.start.linkedClass = 'Position';
      model.properties.start.default = defaultValue;
      model.properties.start.generateDefault = () => ({ '@class': 'GenomicPosition' });
      const form = renderForm(model, FORM_VARIANT.EDIT);

      expect(update(form, { 'start.pos': 5 }).content.start).toEqual({ ...defaultValue, pos: 5 });
      expect(defaultValue).toEqual({ '@class': 'ProteinPosition', refAA: 'D' });
    });

    test('dotted paths generate the second breakpoint using the first breakpoint class', () => {
      const form = renderForm(schema.get('PositionalVariant'), FORM_VARIANT.EDIT);
      act(() => form.result.current.update({
        type: { '@rid': '#1:2', displayName: 'fusion' },
        break1Start: { '@class': 'ProteinPosition', pos: 1 },
        'break2Start.pos': 5,
      }, { replace: true }));

      expect(form.result.current.content.break2Start).toEqual({ '@class': 'ProteinPosition', pos: 5 });
    });

    test('rebuilds displayNameTemplate when a template input changes', () => {
      const generateDefault = vi.fn((record) => `template-${record.subject}`);
      const model: Model = {
        name: 'Statement',
        properties: {
          subject: { name: 'subject', type: 'string' },
          displayNameTemplate: { name: 'displayNameTemplate', type: 'string', generateDefault },
        },
      };
      const state = update(renderForm(model, FORM_VARIANT.EDIT, { subject: 'a', displayNameTemplate: 'old' }), { subject: 'b' });

      expect(state.content.displayNameTemplate).toBe('template-b');
      expect(generateDefault).toHaveBeenCalledOnce();
    });

    test('preserves a custom statement template when opening or editing unrelated fields', () => {
      const form = renderForm(schema.get('Statement'), FORM_VARIANT.EDIT, { displayNameTemplate: 'custom' });

      expect(form.result.current.content.displayNameTemplate).toBe('custom');
      expect(update(form, { comment: 'updated' }).content.displayNameTemplate).toBe('custom');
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
        const form = renderForm(makeModel(), FORM_VARIANT.NEW, { start: { '@class': 'GenomicPosition', pos: 1 } });

        expect(form.result.current.content.start).toEqual({ '@class': 'GenomicPosition', pos: 1 });
        expect(update(form, { start: null }).content.start).toBeNull();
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
      const form = renderForm(makeModel(), FORM_VARIANT.NEW, { other: 'ok' }, { additionalValidationFn });

      expect(form.result.current.validation).toMatchObject({ valid: true, message: '' });

      const state = update(form, { other: 'bad' });

      expect(state.validation).toMatchObject({ valid: false, message: 'other is bad' });
      expect(additionalValidationFn).toHaveBeenLastCalledWith(state.content);
    });

    test('treats view forms as valid without displaying additional errors', () => {
      const model = makeModel();
      const initialValue = { other: 'bad' };
      const form = renderForm(model, FORM_VARIANT.VIEW, initialValue, { additionalValidationFn: () => 'other is bad' });

      expect(form.result.current.validation).toMatchObject({ valid: true, message: '' });
      form.rerender({ model, variant: FORM_VARIANT.EDIT, initialValue });
      expect(form.result.current.validation).toMatchObject({ valid: false, message: 'other is bad' });
    });
  });

  describe('actions', () => {
    const actionModel = (name = 'Mock', routeName = '/mocks'): Model => ({
      name,
      routeName,
      properties: {
        name: { name: 'name', type: 'string' },
        displayName: { name: 'displayName', type: 'string', readOnly: true },
      },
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

    describe('hidden and read-only fields', () => {
      const hiddenModel = (): Model => ({
        name: 'Mock',
        routeName: '/mocks',
        properties: {
          name: { name: 'name', type: 'string' },
          kind: { name: 'kind', type: 'string' },
          detail: { name: 'detail', type: 'string', nullable: true },
          nullableHidden: {
            name: 'nullableHidden', type: 'string', hide: true, nullable: true,
          },
          nonNullableHidden: {
            name: 'nonNullableHidden', type: 'string', hide: true, nullable: false,
          },
          unsetHidden: {
            name: 'unsetHidden', type: 'string', hide: true, nullable: true,
          },
          displayName: { name: 'displayName', type: 'string', readOnly: true },
          groupRestrictions: {
            name: 'groupRestrictions', type: 'string', hide: true, readOnly: true, nullable: true,
          },
        },
        conditional: (properties, form) => {
          properties.detail.hide = form.content.kind === 'special';
        },
      });

      test('update clears stored nullable hidden fields and omits the rest', async () => {
        const patch = vi.spyOn(api, 'patch').mockResolvedValue(created);
        const form = renderForm(hiddenModel(), FORM_VARIANT.EDIT, {
          '@class': 'Mock',
          '@rid': '#1:2',
          name: 'n',
          kind: 'ordinary',
          detail: 'd',
          nullableHidden: 'a',
          nonNullableHidden: 'b',
          displayName: 'display',
          groupRestrictions: '#4:1',
        });
        update(form, { kind: 'special' });

        act(() => form.result.current.action.submit());

        await waitFor(() => expect(patch).toHaveBeenCalled());
        expect(patch).toHaveBeenCalledWith('/mocks/1:2', {
          '@class': 'Mock',
          '@rid': '#1:2',
          name: 'n',
          kind: 'special',
          detail: null,
          nullableHidden: null,
        });
      });

      test('create omits hidden and read-only fields', async () => {
        const post = vi.spyOn(api, 'post').mockResolvedValue(created);
        const form = renderForm(hiddenModel(), FORM_VARIANT.NEW, {
          name: 'n',
          nullableHidden: 'a',
          nonNullableHidden: 'b',
          displayName: 'display',
          groupRestrictions: '#4:1',
        });

        act(() => form.result.current.action.submit());

        await waitFor(() => expect(post).toHaveBeenCalled());
        expect(post).toHaveBeenCalledWith('/mocks', { '@class': 'Mock', name: 'n' });
      });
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

    test('applies conditional properties in view without changing the content', () => {
      const model = conditionalModel();

      model.conditional = (properties, form) => {
        properties.detail.hide = form.content.kind === 'special';
      };

      const initialValue = { kind: 'special', detail: 'keep' };
      const form = renderForm(model, FORM_VARIANT.VIEW, initialValue);

      expect(form.result.current.model.properties.detail.hide).toBe(true);
      expect(form.result.current.content).toEqual(initialValue);

      form.rerender({ model, variant: FORM_VARIANT.VIEW, initialValue: { kind: 'ordinary', detail: 'keep' } });
      expect(form.result.current.model.properties.detail.hide).toBe(false);
      expect(form.result.current.content.detail).toBe('keep');
    });

    test('initializes defaults according to conditional requiredness', () => {
      const model = conditionalModel();
      model.properties.detail.default = 'fallback';

      expect(renderForm(model, FORM_VARIANT.NEW, { kind: 'ordinary' }).result.current.content.detail).toBeUndefined();
      expect(renderForm(model, FORM_VARIANT.NEW, { kind: 'special' }).result.current.content.detail).toBe('fallback');
    });

    test('clears hidden editable fields after applying conditions, but preserves read-only fields', () => {
      const model: Model = {
        name: 'Mock',
        properties: {
          kind: { name: 'kind', type: 'string' },
          detail: { name: 'detail', type: 'string' },
          hidden: {
            name: 'hidden', type: 'string', hide: true, mandatory: true, default: 'fallback',
          },
          absentHidden: { name: 'absentHidden', type: 'string', hide: true },
          comment: { name: 'comment', type: 'string', hide: true },
          readOnly: {
            name: 'readOnly', type: 'string', hide: true, readOnly: true,
          },
          '@class': {
            name: '@class', type: 'string', hide: true, readOnly: true,
          },
          groupRestrictions: {
            name: 'groupRestrictions', type: 'string', hide: true, readOnly: true,
          },
        },
        conditional: (properties, form) => {
          properties.detail.hide = form.content.kind === 'special';
        },
      };
      const form = renderForm(model, FORM_VARIANT.EDIT, {
        kind: 'ordinary',
        detail: 'keep until hidden',
        hidden: 'hidden value',
        comment: 'comment',
        readOnly: 'read-only value',
        '@class': 'Mock',
        groupRestrictions: 'metadata value',
      });
      expect(form.result.current.content).toMatchObject({
        detail: 'keep until hidden',
        hidden: null,
        comment: null,
        readOnly: 'read-only value',
        '@class': 'Mock',
        groupRestrictions: 'metadata value',
      });
      const state = update(form, { kind: 'special' });

      expect(state.content).toMatchObject({
        kind: 'special',
        detail: null,
        hidden: null,
        absentHidden: null,
        comment: null,
        readOnly: 'read-only value',
        '@class': 'Mock',
        groupRestrictions: 'metadata value',
      });
    });

    test('applies defaults to missing mandatory fields on update', () => {
      const model: Model = {
        name: 'Mock',
        properties: {
          kind: { name: 'kind', type: 'string' },
          fixed: { name: 'fixed', type: 'string', default: 'fallback' },
          derived: { name: 'derived', type: 'string', generateDefault: (record) => `from-${record.kind}` },
          present: {
            name: 'present', type: 'string', mandatory: true, default: 'fallback',
          },
          empty: {
            name: 'empty', type: 'string', mandatory: true, default: 'fallback',
          },
          optional: { name: 'optional', type: 'string', default: 'fallback' },
          readOnly: {
            name: 'readOnly', type: 'string', mandatory: true, readOnly: true, default: 'fallback',
          },
        },
        conditional: (properties, form) => {
          properties.fixed.mandatory = form.content.kind === 'special';
          properties.derived.mandatory = form.content.kind === 'special';
        },
      };
      const form = renderForm(model, FORM_VARIANT.EDIT, {
        kind: 'ordinary', fixed: null, present: 'provided', empty: '',
      });
      const state = update(form, { kind: 'special' });

      expect(state.content).toMatchObject({
        fixed: 'fallback', derived: 'from-special', present: 'provided', empty: '',
      });
      expect(state.content.optional).toBeUndefined();
      expect(state.content.readOnly).toBeUndefined();
      expect(update(form, { fixed: null }).content.fixed).toBe('fallback');
    });

    test('initializes and clears the second breakpoint as its requiredness changes', () => {
      const model = schema.get('PositionalVariant');
      const form = renderForm(model, FORM_VARIANT.EDIT, {
        '@class': 'PositionalVariant',
        type: { '@rid': '#1:1', displayName: 'substitution' },
        break1Start: { '@class': 'ProteinPosition', pos: 1 },
        break2End: { '@class': 'ProteinPosition', pos: 3 },
        reference2: { '@rid': '#2:1' },
      });
      expect(form.result.current.content.break2Start).toBeNull();
      const fusion = update(form, { type: { '@rid': '#1:2', displayName: 'fusion' } });

      expect(fusion.content.break2Start).toEqual({ '@class': 'ProteinPosition' });
      expect(fusion.content['@class']).toBe('PositionalVariant');

      const substitution = update(form, { type: { '@rid': '#1:1', displayName: 'substitution' } });

      expect(substitution.content.break2Start).toBeNull();
      expect(substitution.content.break2End).toBeNull();
      expect(substitution.content.reference2).toBeNull();
      expect(update(form, { type: { '@rid': '#1:2', displayName: 'fusion' } }).content.break2Start)
        .toEqual({ '@class': 'ProteinPosition' });
    });

    test('does not initialize the optional second breakpoint for a new substitution', () => {
      const state = renderForm(schema.get('PositionalVariant'), FORM_VARIANT.NEW, {
        type: { '@rid': '#1:1', displayName: 'substitution' },
        break1Start: { '@class': 'GenomicPosition', pos: 1 },
      }).result.current;

      expect(state.model.properties.break2Start.mandatory).toBe(false);
      expect(state.content.break2Start).toBeNull();
    });

    test('generates a missing mandatory breakpoint when an edit form opens', () => {
      const form = renderForm(schema.get('PositionalVariant'), FORM_VARIANT.EDIT, {
        type: { '@rid': '#1:2', displayName: 'fusion' },
        break1Start: { '@class': 'GenomicPosition', pos: 1 },
      });

      expect(form.result.current.content.break2Start).toEqual({ '@class': 'GenomicPosition' });
    });

    test('initializes a missing mandatory first breakpoint on edit and update', () => {
      const form = renderForm(schema.get('PositionalVariant'), FORM_VARIANT.EDIT);

      expect(form.result.current.content.break1Start).toEqual({ '@class': 'Position' });
      expect(update(form, { break1Start: null }).content.break1Start).toEqual({ '@class': 'Position' });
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
      const special = update(form, { kind: 'special' });
      expect(special.model.properties.detail.mandatory).toBe(true);
      expect(special.validation.valid).toBe(false);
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
      expect(form.result.current.model.properties.detail.mandatory).toBe(true);
      form.rerender({ model: second, variant: FORM_VARIANT.NEW, initialValue: { kind: 'special' } });

      expect(form.result.current.model.properties.detail.mandatory).toBe(true);
      expect(second.properties).toBe(originalProperties);
      expect(second.properties.detail.mandatory).toBeUndefined();
    });
  });
});

describe('shouldHideField', () => {
  type Prop = Parameters<typeof shouldHideField>[1];
  const prop = (overrides: Partial<Prop> = {}) => ({ name: 'prop', type: 'string', ...overrides }) as Prop;

  test.each([
    [true, FORM_VARIANT.EDIT, false, 'value'],
    [false, FORM_VARIANT.VIEW, true, ''],
  ])('uses the explicit hide flag (%s) when set', (hide, variant, readOnly, value) => {
    expect(shouldHideField(variant, prop({ hide, readOnly }), value)).toBe(hide);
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
  ])('%s form with readOnly=%s and value=%s is hidden: %s', (variant, readOnly, value, expected) => {
    expect(Boolean(shouldHideField(variant, prop({ readOnly }), value))).toBe(expected);
  });
});
