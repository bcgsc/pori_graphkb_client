/**
 * Basic formContent and error management states
 */
import { produce, setAutoFreeze } from 'immer';
import { cloneDeep, intersection, set } from 'lodash';
import { useSnackbar } from 'notistack';
import React, {
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useReducer,
} from 'react';
import { useMutation, useQueryClient } from 'react-query';

import api from '@/services/api';
import schema, { SchemaClassDefinition, SchemaPropertyDefinition } from '@/services/schema';

import { useAuth } from '../Auth';
import { GeneralRecordType } from '../types';
import { FORM_VARIANT } from '../util';

setAutoFreeze(false);

/**
 * Build the api request body from the form content
 * - linked records are replaced by their record IDs
 * - fields the user can't set/see are omitted
 * - when an original record is given, its stored values for user settable fields which are now hidden are cleared
 */
const preparePayload = (
  content,
  properties: SchemaClassDefinition['properties'] = {},
  original?: GeneralRecordType,
) => {
  if (typeof content !== 'object' || content === null) {
    return content;
  }
  const payload = {};
  Object.entries(content).forEach(([key, value]) => {
    const prop = properties[key];

    if (value === undefined || /^(in|out)_\w+$/.exec(key) || prop?.readOnly) {
      return;
    }
    if (prop?.hide) {
      // if property is not nullable, can't clear until KBDEV-1646 is resolved
      if (original && original[key] !== undefined && prop?.nullable) {
        payload[key] = null;
      }
      return;
    }
    if (Array.isArray(value)) {
      payload[key] = value.map((item) => item?.['@rid'] || preparePayload(item));
    } else {
      payload[key] = value?.['@rid'] || value;
    }
  });

  return payload;
};

interface PartialSchemaClassDefinition extends Omit<Partial<SchemaClassDefinition>, 'name' | 'properties'> {
  name: string;
  properties: SchemaClassDefinition['properties'];
  // used internally by reducer to keep a copy of the original properties before any modifications
  _properties?: SchemaClassDefinition['properties'];
}

interface ReducerState {
  /** the content/values by field names of the current form */
  content: GeneralRecordType;
  /** the form errors by field names */
  validation: ReturnType<typeof schema.validateValue>;
  /** true when the form has been changed from the initial value */
  isDirty: boolean;
  /** the variant of the form (ex. view) */
  variant: FORM_VARIANT;
  model: PartialSchemaClassDefinition;
}

export interface FormContextState extends ReducerState {
  update: (updates: Record<string, unknown>, options?: { replace?: boolean }) => void;
  /** update a single field */
  updateField: (name: string, value: unknown) => void;
  /** update a single field using a synthetic event */
  updateFieldEvent: (event: { target: { name: string; value: unknown } }) => void;
  /** setter for setting the formIsDirty property */
  setDirty: (dirty: boolean) => void;
  disabled: boolean;
  /** names of hidden fields with stored values which will be cleared when the changes are submitted */
  clearedFields?: string[];
  action: {
    error: Error | null;
    inProgress: boolean,
    errorMessage: string | undefined;
    actionType: string | undefined;
    submit: () => void;
    delete: () => void;
  }
}

export const FormContext = React.createContext<FormContextState | null>(null);

export const useFormContext = () => {
  const value = useContext(FormContext);

  if (!value) {
    throw new Error('missing FormContext provider');
  }
  return value;
};

interface UseSchemaFormOptions {
  /** the form type/variant (ex. view) */
  variant?: FORM_VARIANT;
  /** a function which should return an error message if failed and empty string if passed. Accepts the formContent as input */
  additionalValidationFn?: ((content: unknown) => string) | null;
  onActionSuccess?: (result?: GeneralRecordType) => void;
}

enum ACTION_TYPE {
  UPDATE_FORM = 'UPDATE_FORM',
  RESET_FORM = 'RESET_FORM',
  SET_FORM_DIRTY = 'SET_FORM_DIRTY',
}

type PayloadMap = {
  [ACTION_TYPE.RESET_FORM]: {
    model: ReducerState['model'];
    initialValue: GeneralRecordType | undefined;
    variant: FORM_VARIANT;
  };
  [ACTION_TYPE.UPDATE_FORM]: { updates: Record<string, unknown>; replace?: boolean };
};

type Action<T extends ACTION_TYPE> = T extends keyof PayloadMap ? { type: T; payload: PayloadMap[T] } : { type: T };

function getDefaultValue(prop: SchemaPropertyDefinition, content: GeneralRecordType) {
  if (prop.default !== undefined) {
    return cloneDeep(prop.default);
  } if (prop.generateDefault) {
    return prop.generateDefault(content);
  } if (prop.linkedClass && prop.type === 'embedded') {
    return { '@class': prop.linkedClass };
  }
  return undefined;
}

// eslint-disable-next-line consistent-return
export function reducer<T extends ACTION_TYPE>(draft: ReducerState, action: Action<T>): ReducerState | void {
  if (action.type === ACTION_TYPE.SET_FORM_DIRTY) {
    draft.isDirty = true;
    return;
  }

  if (action.type === ACTION_TYPE.RESET_FORM) {
    const payload = action.payload as PayloadMap[ACTION_TYPE.RESET_FORM];

    draft.model = { ...payload.model };
    draft.content = cloneDeep(payload.initialValue ?? {});
    draft.variant = payload.variant;
    draft.isDirty = payload.variant === FORM_VARIANT.EDIT;
    draft.validation = { valid: true, properties: {} };
  } else if (action.type === ACTION_TYPE.UPDATE_FORM) {
    const { model } = draft;
    draft.isDirty = true;
    const { updates, replace } = action.payload as PayloadMap[ACTION_TYPE.UPDATE_FORM];

    if (replace) {
      draft.content = {};
    }
    Object.entries(updates).forEach(([propPath, propValue]) => {
      const [propName, subPropName] = propPath.split('.');
      const propModel = model.properties[propName];

      if (propModel && subPropName) {
        draft.content[propName] ??= getDefaultValue(propModel, draft.content);
        draft.content[propName][subPropName] = propValue;
      } else {
        set(draft.content, propPath, propValue);
      }
    });
  }

  draft.model._properties ??= draft.model.properties;
  draft.model.properties = produce(draft.model._properties, (draftProps) => {
    draft.model.conditional?.(draftProps, draft);
  });

  if ([FORM_VARIANT.NEW, FORM_VARIANT.EDIT].includes(draft.variant)) {
    // apply defaults
    const { model } = draft;
    Object.entries(model.properties).forEach(([propName, prop]) => {
      if (prop.readOnly) return;
      if (model.name === 'Statement' && prop.name === 'displayNameTemplate') {
        if (!draft.content[prop.name]) {
          draft.content[prop.name as string] = getDefaultValue(prop, draft.content);
        } else if (action.type === ACTION_TYPE.UPDATE_FORM) {
          const { updates } = action.payload as PayloadMap[ACTION_TYPE.UPDATE_FORM];
          const updatedFields = Object.keys(updates).map((key) => key.split('.')[0]);

          if (intersection(updatedFields, ['subject', 'conditions', 'relevance']).length > 0) {
            // overwrite
            draft.content[prop.name as string] = getDefaultValue(prop, draft.content);
          }
        }
      } else if (prop.hide) {
        draft.content[propName] = null;
      } else if (prop.mandatory) {
        draft.content[propName] ??= getDefaultValue(prop, draft.content);
      }

      if (prop.type === 'embedded' && prop.linkedClass) {
        filterEmbeddedValue(prop, draft.content[propName]);
      }
    });
  }

  if (FORM_VARIANT.VIEW === draft.variant) {
    draft.validation = { valid: true, properties: {} };
  } else {
    Object.entries(draft.model.properties).forEach(([propName, propModel]) => {
      draft.validation.properties ??= {};
      draft.validation.properties[propName] ??= { valid: true };
      const prev = draft.validation.properties[propName];
      const result = schema.validateValue(propModel, draft.content[propName]);
      prev.valid = result.valid;
      prev.message = result.message;
      prev.items = result.items;
      prev.properties = result.properties;
    });

    draft.validation.valid = Object.values(draft.validation.properties ?? {}).every((r) => r?.valid !== false);
  }
}

/**
 * Filters out invalid properties from an embedded value based on the linked model/specified class.
 *
 * if not an embedded property or no linked class, returns the value as is.
 */
function filterEmbeddedValue(prop: FormContextState['model']['properties'][string], value: unknown): void {
  if (!value || !prop.linkedClass || prop.type !== 'embedded' || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((v) => filterEmbeddedValue(prop, v));
    return;
  }

  let model = schema.get(prop.linkedClass);

  if (value['@class'] && (value['@class'] === prop.linkedClass || schema.inheritsFrom(value['@class'], prop.linkedClass))) {
    model = schema.get(value['@class']);
  }

  if (model.isAbstract) return;

  value['@class'] = model.name;

  Object.keys(value).forEach((key) => {
    if (key !== '@class' && !model.properties[key]) {
      delete value[key];
    }
  });
}

export function shouldHideField(
  variant: FORM_VARIANT,
  prop: FormContextState['model']['properties'][string],
  value: unknown,
): boolean {
  const isEmpty = value === '' || value === null || value === undefined;

  return prop.hide ?? (
    (variant === FORM_VARIANT.NEW && prop.readOnly)
    || (variant === FORM_VARIANT.EDIT && prop.readOnly && isEmpty)
    || (variant === FORM_VARIANT.VIEW && isEmpty)
  );
}

/**
 * Sets up two objects for handling form content and errors when the properties are not known
 *
 * @param initialFieldDefs field definitions to use in validating the form
 * @param initialValue the start value of the form content
 * @param props extra options
 *
 * @returns {UseSchemaFormReturnType} the form context values
 */
const useSchemaForm = (
  initialModel: FormContextState['model'],
  initialValue: GeneralRecordType | undefined,
  { variant = FORM_VARIANT.VIEW, additionalValidationFn, onActionSuccess }: UseSchemaFormOptions = {},
): FormContextState => {
  const queryClient = useQueryClient();
  const snackbar = useSnackbar();
  const [state, dispatch] = useReducer(produce(reducer), produce(reducer)({
    model: initialModel,
    content: initialValue ?? {},
    variant,
    isDirty: false,
    validation: { valid: true, properties: {} },
  }, { type: ACTION_TYPE.RESET_FORM, payload: { model: initialModel, initialValue, variant } }));

  // reset form state if any of initial value/model/variant change
  useLayoutEffect(() => {
    dispatch({ type: ACTION_TYPE.RESET_FORM, payload: { model: initialModel, initialValue, variant } });
  }, [variant, initialValue, initialModel]);

  const additionalValidationError = useMemo(() => {
    if (!additionalValidationFn || state.variant === FORM_VARIANT.VIEW) return '';
    return additionalValidationFn(state.content);
  }, [state.content, additionalValidationFn, state.variant]);

  const hasErrors = Boolean(additionalValidationError || !state.validation.valid);

  // mirrors the hidden field handling in preparePayload
  const clearedFields = useMemo(() => {
    if (variant !== FORM_VARIANT.EDIT || !initialValue) return [];
    return Object.entries(state.model.properties)
      .filter(([propName, prop]) => prop.hide && !prop.readOnly && prop.nullable
        && initialValue[propName] !== undefined && initialValue[propName] !== null)
      .map(([propName]) => propName);
  }, [variant, initialValue, state.model.properties]);

  const update = useCallback((updates: Record<string, unknown>, opts?: { replace?: boolean }) => {
    dispatch({ type: ACTION_TYPE.UPDATE_FORM, payload: { updates, replace: opts?.replace } });
  }, []);

  // provide an update callback which includes the validation step
  const updateField = useCallback((propPath: string, propValue: unknown) => {
    update({ [propPath]: propValue });
  }, [update]);

  const updateFieldEvent = useCallback(({ target }) => {
    // add the new value to the field
    const eventName = target.name || (target.getAttribute && target.getAttribute('name')); // name of the form field triggering the event
    const eventValue = target.value;
    update({ [eventName]: eventValue });
  }, [update]);

  const setDirty = useCallback(() => {
    dispatch({ type: ACTION_TYPE.SET_FORM_DIRTY });
  }, []);

  const auth = useAuth();

  const mutation = useMutation({
    mutationFn: async ({ actionType }: { actionType: 'create' | 'update' | 'delete' }) => {
      const { routeName } = state.model;
      const rid = state.content['@rid']?.replace(/^#/, '');

      if (!routeName) {
        throw new Error(`actions are not supported for model of type ${state.model.name} due to missing routeName.`);
      }

      if (actionType === 'delete') {
        return api.delete(`${routeName}/${rid}`);
      }
      const payload = preparePayload(state.content, state.model.properties, actionType === 'update' ? initialValue : undefined);
      payload['@class'] ??= state.model.name;

      if (actionType === 'create') {
        if (state.model.name === 'Statement') {
          payload.reviewStatus ??= 'initial';

          if (!payload.reviews) {
            payload.reviews = [{
              status: 'initial',
              comment: '',
              createdBy: auth.user?.['@rid'],
            }];
          }
        }
        return api.post(routeName, payload);
      }
      return api.patch(`${routeName}/${rid}`, payload);
    },
    onSuccess: (result, { actionType }) => {
      const { routeName } = state.model;

      if (result['@rid'] && routeName) {
        const cleanRid = result['@rid'].replace(/^#/, '');

        queryClient.invalidateQueries({
          predicate: (query) => {
            const queryString = String(query.queryKey[0]);
            return queryString.includes(routeName) && queryString.includes(cleanRid);
          },
        });

        if (actionType !== 'delete') {
          queryClient.refetchQueries({
            predicate: (query) => {
              const queryString = String(query.queryKey[0]);
              return queryString.includes(routeName) && queryString.includes(cleanRid);
            },
          });
        }
      }

      snackbar.enqueueSnackbar(`Successfully ${actionType}d the record ${result['@rid']}`, { variant: 'success' });
      onActionSuccess?.(result);
    },
  });
  const { mutate } = mutation;

  const handleSubmit = useCallback(() => {
    if (hasErrors) {
      // bring up the snackbar for errors
      console.error(state.validation);
      snackbar.enqueueSnackbar('There are errors in the form which must be resolved before it can be submitted.', { variant: 'error' });
      dispatch({ type: ACTION_TYPE.SET_FORM_DIRTY });
    } else if (variant === FORM_VARIANT.EDIT && !state.isDirty) {
      snackbar.enqueueSnackbar('no changes to submit');
      onActionSuccess?.();
    } else {
      // ok to submit
      mutate({ actionType: variant === FORM_VARIANT.NEW ? 'create' : 'update' });
    }
  }, [hasErrors, variant, state.isDirty, state.validation, snackbar, onActionSuccess, mutate]);

  const handleDelete = useCallback(() => {
    mutate({ actionType: 'delete' });
  }, [mutate]);

  return {
    content: state.content,
    validation: {
      ...state.validation,
      valid: !hasErrors,
      message: additionalValidationError,
    },
    isDirty: state.isDirty,
    variant,
    setDirty,
    update,
    updateField,
    updateFieldEvent,
    model: state.model,
    clearedFields,
    disabled: mutation.isPending && variant !== FORM_VARIANT.VIEW,
    action: {
      error: mutation.error,
      inProgress: mutation.isPending,
      errorMessage: mutation.error ? `An error occurred while ${mutation?.variables?.actionType.slice(0, -1) ?? 'submitt'}ing record.` : undefined,
      actionType: mutation.variables?.actionType ?? undefined,
      submit: handleSubmit,
      delete: handleDelete,
    },
  };
};

export function useEmbeddedForm(
  propName: string,
  defaultLinkedClass: string | undefined,
  args: { disabled?: boolean, readOnly?: boolean },
): FormContextState {
  const form = useFormContext();
  const { update: updateParentForm } = form;
  const content = useMemo(() => form.content[propName] ?? {}, [form.content, propName]);
  const validation = useMemo(() => form.validation.properties?.[propName] ?? { valid: true }, [form.validation.properties, propName]);
  const prop = form.model.properties[propName];
  const propClass = schema.get(content['@class'] ?? defaultLinkedClass ?? prop.linkedClass);
  const update = useCallback((updates: Record<string, unknown>) => {
    const parentUpdates: Record<string, unknown> = {
      [`${propName}.@class`]: propClass.name,
    };
    Object.entries(updates).forEach(([key, value]) => {
      parentUpdates[`${propName}.${key}`] = value;
    });
    updateParentForm(parentUpdates);
  }, [propName, updateParentForm, propClass]);
  const updateFieldEvent = useCallback((e) => {
    update({ [e.target.name]: e.target.value });
  }, [update]);
  const updateField = useCallback((name, value) => {
    update({ [name]: value });
  }, [update]);

  return {
    action: form.action,
    content,
    validation,
    isDirty: form.isDirty,
    variant: args.readOnly ? FORM_VARIANT.VIEW : form.variant,
    disabled: args.disabled || form.disabled,
    setDirty: form.setDirty,
    model: propClass,
    updateFieldEvent,
    updateField,
    update,
  };
}

export default useSchemaForm;
