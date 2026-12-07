import type { StoryObj } from '@storybook/react-vite';
import { delay, HttpResponse } from 'msw';
import {
  expect, fn, screen, waitFor, within,
} from 'storybook/test';

import { GeneralRecordType } from '@/components/types';
import preview, {
  DEFAULT_USER_RECORD,
  hasFinishedLoading,
  http,
  selectOption,
  view, ViewPreviewType,
} from '#.storybook/preview';

const meta = preview.type<ViewPreviewType>().meta({ ...view, title: 'Views/NewRecordView' });

export const NewSource = meta.story({
  args: {
    path: '/new/source',
    auth: { hasWriteAccess: true },
  },
});

export const NewSourceAsAdmin = meta.story({
  args: {
    path: '/new/source',
    auth: { hasWriteAccess: true, isAdmin: true },
  },
});

export const NewOntology = meta.story({
  args: {
    path: '/new/ontology',
    auth: { hasWriteAccess: true },
  },
});

export const NewFeature = meta.story({
  args: {
    path: '/new/Feature',
    auth: { hasWriteAccess: true },
  },
});

export const NewVariant = meta.story({
  args: {
    path: '/new/variant',
    auth: { hasWriteAccess: true },
  },
});

export const NewCategoryVariant = meta.story({
  args: {
    path: '/new/CategoryVariant',
    auth: { hasWriteAccess: true },
  },
});

const VOCABULARY = [
  { '@rid': '#111:111', '@class': 'Vocabulary', displayName: 'fusion' },
  { '@rid': '#111:222', '@class': 'Vocabulary', displayName: 'substitution' },
  { '@rid': '#111:333', '@class': 'Vocabulary', displayName: 'deletion' },
];

const FEATURES = [
  { '@rid': '#21:1', '@class': 'Feature', displayName: 'KRAS' },
  { '@rid': '#21:2', '@class': 'Feature', displayName: 'NTRK1' },
];

const variantQuery = http.gkb.query((body) => {
  if (body.target === 'Vocabulary') {
    return VOCABULARY;
  }

  if (body.target === 'Feature') {
    return FEATURES;
  }
  return [];
});

const linkedRecord = (linkable: GeneralRecordType[], ridOrRids: unknown) => {
  if (Array.isArray(ridOrRids)) {
    return ridOrRids.map((rid) => linkedRecord(linkable, rid));
  }
  if (ridOrRids && typeof ridOrRids === 'object') {
    return Object.fromEntries(Object.entries(ridOrRids).map(([key, value]) => [key, linkedRecord(linkable, value)]));
  }
  if (typeof ridOrRids !== 'string' || !ridOrRids.startsWith('#')) {
    return ridOrRids;
  }
  return linkable.find((record) => record['@rid'] === ridOrRids) ?? ridOrRids;
};

/**
 * Mocks creating a record and then fetching it (ex. after the redirect to its view).
 * The fetched record is built from what was posted (plus the given api generated fields), with links resolved to the mock records.
 */
function mockCreate(
  route: `/api/${string}`,
  generated: { '@class': string; '@rid': string },
  linkableRecords: GeneralRecordType[],
  onRequestSpy?: ReturnType<typeof fn>,
) {
  let created: Record<string, unknown> | undefined;
  const linkable = [...linkableRecords, DEFAULT_USER_RECORD];

  return [
    http.gkb.post(route, (body) => {
      created = { ...body, ...generated };
      return { result: created };
    }, onRequestSpy),
    http.gkb.get(`${route}/:rid`, () => {
      if (!created) {
        return HttpResponse.json({ message: 'record has not been created', name: 'NoRecordFoundError' }, { status: 404 });
      }
      return HttpResponse.json({
        result: Object.fromEntries(Object.entries(created).map(([key, value]) => [key, linkedRecord(linkable, value)])),
      });
    }),
  ];
}

type PlayContext = Parameters<NonNullable<StoryObj['play']>>[0];

const getPositions = (canvas: PlayContext['canvas']) => canvas.getAllByLabelText<HTMLInputElement>(/^pos\b/i);

async function enterText({ userEvent }: Pick<PlayContext, 'userEvent'>, input: HTMLElement, text: string) {
  await userEvent.type(input, text);
}

async function selectRecord(context: Pick<PlayContext, 'userEvent'>, input: HTMLElement, search: string, option: string) {
  await enterText(context, input, search);
  await context.userEvent.click(await screen.findByText(option));
}

/** submits the form and waits for the redirect to the view of the created variant */
async function submitAndWaitForView(context: Pick<PlayContext, 'canvas' | 'userEvent' | 'step'>) {
  const { canvas, userEvent } = context;
  const submitBtn = canvas.getByText('SUBMIT');
  await waitFor(() => expect(submitBtn).toBeEnabled());
  await userEvent.click(submitBtn);

  await expect(canvas.findByText('PositionalVariant #50:1')).resolves.toBeInTheDocument();
  await hasFinishedLoading(context);
}

export const NewPositionalVariant = meta.story({
  args: {
    path: '/new/PositionalVariant',
    auth: { hasWriteAccess: true },
  },
  beforeEach({ msw, args }) {
    msw.use(
      variantQuery,
      ...mockCreate('/api/positionalvariants', { '@class': 'PositionalVariant', '@rid': '#50:1' }, [...VOCABULARY, ...FEATURES], args.onRequestSpy),
    );
  },
});

export const NewPositionalVariantFusion = NewPositionalVariant.extend({
  play: async (context) => {
    const { canvas, userEvent, step } = context;
    await hasFinishedLoading({ canvas, step });
    await selectOption(canvas, userEvent, /^type/i, /^fusion/i);
    await expect(canvas.findByText('First Breakpoint')).resolves.toBeInTheDocument();
    await expect(canvas.findByText('Second Breakpoint')).resolves.toBeInTheDocument();

    const [reference1, reference2] = await canvas.findAllByLabelText(/^reference/i);
    await selectRecord(context, reference1, 'K', 'KRAS (#21:1)');
    await selectRecord(context, reference2, 'N', 'NTRK1 (#21:2)');

    // mark both breakpoints as ranges so the end positions are shown
    const uncertain = await canvas.findAllByRole('checkbox', { name: /uncertain position/i });
    expect(uncertain).toHaveLength(2);
    await userEvent.click(uncertain[0]);
    await userEvent.click(uncertain[1]);

    // in order: break1Start, break1End, break2Start, break2End
    await waitFor(() => expect(getPositions(canvas)).toHaveLength(4));
    const positions = getPositions(canvas);
    await enterText(context, positions[0], '10');
    await enterText(context, positions[1], '15');
    await enterText(context, positions[2], '20');
    await enterText(context, positions[3], '25');
    const submitBtn = canvas.getByText('SUBMIT');
    await waitFor(() => expect(submitBtn).toBeEnabled());
  },
});

NewPositionalVariantFusion.test('submitting the filled out form shows the created variant with the entered values', async (context) => {
  const { canvas } = context;
  await submitAndWaitForView(context);

  await expect(canvas.findByText('fusion (#111:111)')).resolves.toBeInTheDocument();
  await expect(canvas.findByText('KRAS (#21:1)')).resolves.toBeInTheDocument();
  await expect(canvas.findByText('NTRK1 (#21:2)')).resolves.toBeInTheDocument();
  await waitFor(() => {
    expect(getPositions(canvas).map((input) => input.value)).toEqual(['10', '15', '20', '25']);
  });
});

export const NewPositionalVariantSubstitution = NewPositionalVariant.extend({
  play: async ({ canvas, userEvent, step }) => {
    await hasFinishedLoading({ canvas, step });
    await selectOption(canvas, userEvent, /^type/i, /^substitution/i);
    await expect(canvas.findByText('Breakpoint')).resolves.toBeInTheDocument();
    await expect(canvas.queryByText('Second Breakpoint')).not.toBeInTheDocument();
  },
});

NewPositionalVariantSubstitution.test('changing coordinate type affects position forms in later section', async ({ canvas, userEvent, step }) => {
  await hasFinishedLoading({ canvas, step });
  await expect(canvas.findByText('position (GenomicPosition)')).resolves.toBeInTheDocument();
  await selectOption(canvas, userEvent, /coordinate system/i, /^CdsPosition/i);
  await expect(canvas.findByText('position (CdsPosition)')).resolves.toBeInTheDocument();
  await expect(canvas.findByLabelText(/offset/i)).resolves.toBeInTheDocument();
});

NewPositionalVariantSubstitution.test('changing coordinate type to ProteinPosition hides refSeq and truncation', async ({ canvas, userEvent, step }) => {
  await hasFinishedLoading({ canvas, step });
  await expect(canvas.findByLabelText(/^refSeq/i)).resolves.toBeInTheDocument();
  await expect(canvas.findByLabelText(/^truncation/i)).resolves.toBeInTheDocument();
  await selectOption(canvas, userEvent, /coordinate system/i, /^ProteinPosition/i);
  await expect(canvas.findByText('position (ProteinPosition)')).resolves.toBeInTheDocument();
  await expect(canvas.findByLabelText(/^refAA/i)).resolves.toBeInTheDocument();
  await waitFor(() => expect(canvas.queryByLabelText(/^refSeq/i)).not.toBeInTheDocument());
  await expect(canvas.queryByLabelText(/^truncation/i)).not.toBeInTheDocument();
  await expect(canvas.getByLabelText(/^untemplatedSeq(?!size)/i)).toBeInTheDocument();
});

export const NewPositionalVariantOther = NewPositionalVariant.extend({
  play: async (context) => {
    const { canvas, userEvent, step } = context;
    await hasFinishedLoading({ canvas, step });
    await selectOption(canvas, userEvent, /^type/i, /^deletion/i);
    await expect(canvas.findByText('First Breakpoint')).resolves.toBeInTheDocument();
    await expect(canvas.queryByText('Second Breakpoint')).not.toBeInTheDocument();

    const [reference1] = await canvas.findAllByLabelText(/^reference/i);
    await selectRecord(context, reference1, 'K', 'KRAS (#21:1)');

    // in order: break1Start, break2Start
    await waitFor(() => expect(getPositions(canvas)).toHaveLength(1));
    const positions = getPositions(canvas);
    await enterText(context, positions[0], '10');

    const submitBtn = canvas.getByText('SUBMIT');
    await waitFor(() => expect(submitBtn).toBeEnabled());
  },
});

NewPositionalVariantOther.test('submitting the filled out form shows the created variant with the entered values', async (context) => {
  const { canvas, args } = context;

  await submitAndWaitForView(context);
  await waitFor(() => expect(args.onRequestSpy).toHaveBeenCalledWith('POST', '/api/positionalvariants', expect.objectContaining({
    break1Start: {
      '@class': 'GenomicPosition',
      pos: '10',
    },
    type: '#111:333',
    reference1: '#21:1',
  })));

  await expect(canvas.findByText('deletion (#111:333)')).resolves.toBeInTheDocument();
  await expect(canvas.findByText('KRAS (#21:1)')).resolves.toBeInTheDocument();
  await waitFor(() => {
    expect(getPositions(canvas).map((input) => input.value)).toEqual(['10']);
  });
});

export const NewPositionalVariantOtherSecondBreakpoint = NewPositionalVariantOther.extend({
  play: async (context) => {
    await NewPositionalVariantOther.play?.(context);
    const { canvas, userEvent, step } = context;
    await hasFinishedLoading({ canvas, step });
    await userEvent.click(await canvas.findByText('Add Breakpoint'));
    const submitBtn = canvas.getByText('SUBMIT');
    await expect(canvas.findByText('Second Breakpoint')).resolves.toBeInTheDocument();
    await expect(submitBtn).toBeDisabled();

    // in order: break1Start, break2Start
    await waitFor(() => expect(getPositions(canvas)).toHaveLength(2));
    const positions = getPositions(canvas);
    await enterText(context, positions[1], '15');

    await waitFor(() => expect(submitBtn).toBeEnabled());
  },
});

NewPositionalVariantOtherSecondBreakpoint.test('submitting the filled out form shows the created variant with the entered values', async (context) => {
  const { canvas, args } = context;

  await submitAndWaitForView(context);
  await waitFor(() => expect(args.onRequestSpy).toHaveBeenCalledWith('POST', '/api/positionalvariants', expect.objectContaining({
    break1Start: {
      '@class': 'GenomicPosition',
      pos: '10',
    },
    type: '#111:333',
    reference1: '#21:1',
    break2Start: {
      '@class': 'GenomicPosition',
      pos: '15',
    },
  })));

  await expect(canvas.findByText('deletion (#111:333)')).resolves.toBeInTheDocument();
  await expect(canvas.findByText('KRAS (#21:1)')).resolves.toBeInTheDocument();
  await waitFor(() => {
    expect(getPositions(canvas).map((input) => input.value)).toEqual(['10', '15']);
  });
});

NewPositionalVariantOtherSecondBreakpoint.test('can remove 2nd breakpoint', async (context) => {
  const { canvas, userEvent } = context;
  await userEvent.click(await canvas.findByText('Remove Breakpoint'));
  await expect(canvas.queryByText('Second Breakpoint')).not.toBeInTheDocument();
  await expect(canvas.findByText('Add Breakpoint')).resolves.toBeInTheDocument();
  const submitBtn = canvas.getByText('SUBMIT');
  await expect(submitBtn).toBeEnabled();
});

const STATEMENT_LINKABLE_RECORDS = [
  { '@rid': '#11:11', '@class': 'Vocabulary', displayName: 'anything' },
  { '@rid': '#12:23', '@class': 'Vocabulary', displayName: 'anything' },
  { '@rid': '#20:20', '@class': 'Vocabulary', displayName: 'anything' },
  { '@rid': '#90:32', '@class': 'Vocabulary', displayName: 'anything' },
];

export const NewStatement = meta.story({
  args: {
    path: '/new/statement',
    auth: { hasWriteAccess: true },
  },
  beforeEach({ msw, args }) {
    msw.use(
      http.gkb.query((payload) => {
        // to prevent other records causing validation error when running `checkLogicalStatement`
        if (payload.queryType === 'similarTo') {
          return [];
        }

        if (payload.target === 'Vocabulary' && 'filters' in payload && payload.filters) {
          return VOCABULARY;
        }
        if (payload.target === 'Feature') {
          return FEATURES;
        }

        return STATEMENT_LINKABLE_RECORDS;
      }),
      ...mockCreate('/api/statements', { '@class': 'Statement', '@rid': '#111:111' }, STATEMENT_LINKABLE_RECORDS, args.onRequestSpy),
      ...mockCreate('/api/positionalvariants', { '@class': 'PositionalVariant', '@rid': '#50:1' }, [...VOCABULARY, ...FEATURES], args.onRequestSpy),
    );
  },
});

NewStatement.test('creates a positional variant in a dialog and appends it to conditions', async (context) => {
  const { canvas, userEvent, args } = context;
  const conditions = await canvas.findByLabelText(/^conditions/);
  await selectRecord(context, conditions, 'anything', 'anything (#11:11)');
  await enterText(context, conditions, 'KRAS deletion');
  await userEvent.click(await screen.findByRole('option', { name: 'Add "KRAS deletion"' }));
  await userEvent.click(await screen.findByRole('radio', { name: /^PositionalVariant/ }));

  const dialog = await screen.findByRole('dialog', { name: /Create a new PositionalVariant Record/ });
  const dialogCanvas = within(dialog);
  await selectOption(dialogCanvas, userEvent, /^type/i, /^deletion/i);
  const [reference1] = await dialogCanvas.findAllByLabelText(/^reference/i);
  await selectRecord(context, reference1, 'KRAS', 'KRAS (#21:1)');
  await waitFor(() => expect(getPositions(dialogCanvas)).toHaveLength(1));
  const positions = getPositions(dialogCanvas);
  await enterText(context, positions[0], '10');
  const variantSubmit = dialogCanvas.getByText('SUBMIT');
  await waitFor(() => expect(variantSubmit).toBeEnabled());
  await userEvent.click(variantSubmit);

  await waitFor(() => expect(args.onRequestSpy).toHaveBeenCalledWith('POST', '/api/positionalvariants', expect.objectContaining({
    type: '#111:333',
    reference1: '#21:1',
    break1Start: { '@class': 'GenomicPosition', pos: '10' },
  })));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await expect(canvas.findByText('PositionalVariant (#50:1)')).resolves.toBeInTheDocument();
  await expect(canvas.getByText('anything (#11:11)')).toBeInTheDocument();
  await expect(args.onRequestSpy).not.toHaveBeenCalledWith('POST', '/api/statements', expect.anything());

  await selectRecord(context, await canvas.findByLabelText(/^evidence /), 'anything', 'anything (#12:23)');
  await selectRecord(context, await canvas.findByLabelText(/^relevance/), 'anything', 'anything (#90:32)');
  await selectRecord(context, await canvas.findByLabelText(/^subject/), 'anything', 'anything (#20:20)');
  const statementSubmit = canvas.getByText('SUBMIT');
  await waitFor(() => expect(statementSubmit).toBeEnabled());
  await userEvent.click(statementSubmit);
  await waitFor(() => expect(args.onRequestSpy).toHaveBeenCalledWith('POST', '/api/statements', expect.objectContaining({
    conditions: ['#11:11', '#50:1'],
  })));
  await expect(canvas.findByText('Statement #111:111')).resolves.toBeInTheDocument();
});

NewStatement.test('on submit sets reviewStatus as initial and adds empty review if left blank', async ({ canvas, userEvent, args }) => {
  async function selectFromAutocomplete(label: RegExp, value: string) {
    const input = await canvas.findByLabelText(label);
    await userEvent.type(input, value[0]);
    const option = await screen.findByText(value);
    await userEvent.click(option);
  }

  await selectFromAutocomplete(/^conditions/, 'anything (#11:11)');
  await selectFromAutocomplete(/^evidence /, 'anything (#12:23)');
  await selectFromAutocomplete(/^relevance/, 'anything (#90:32)');
  await selectFromAutocomplete(/^subject/, 'anything (#20:20)');
  const submitBtn = canvas.getByText('SUBMIT');
  expect(submitBtn).toBeEnabled();

  await userEvent.click(submitBtn);
  await waitFor(() => expect(args.onRequestSpy).toHaveBeenCalledWith('POST', '/api/statements', expect.objectContaining({
    relevance: '#90:32',
    subject: '#20:20',
    conditions: [
      '#11:11',
    ],
    evidence: [
      '#12:23',
    ],
    displayNameTemplate: '{subject} is {relevance} ({evidence})',
    reviewStatus: 'initial',
    reviews: [
      {
        status: 'initial',
        comment: '',
        createdBy: '#1:1',
      },
    ],
  })));

  await expect(canvas.findByText('Statement #111:111')).resolves.toBeInTheDocument();
  await expect(canvas.findByLabelText(/reviewstatus/i)).resolves.toHaveTextContent('initial');
  await expect(canvas.findByText('bmonkeys (#1:1)')).resolves.toBeInTheDocument();
});

export const NewStatementOptionalFieldsExpanded = NewStatement.extend({
  play: async ({ canvas, userEvent, step }) => {
    await hasFinishedLoading({ canvas, step });
    await userEvent.click(await canvas.findByText('Expand to see additional fields'));
    await expect(canvas.findByText('displayNameTemplate')).resolves.toBeInTheDocument();
  },
});

export const NewRelationship = meta.story({
  args: {
    path: '/new/e',
    auth: { hasWriteAccess: true },
  },
});

export const NewRelationshipAliasOf = meta.story({
  args: {
    path: '/new/AliasOf',
    auth: { hasWriteAccess: true },
  },
});

export const NewRelationshipAliasOfErrorAfterSubmit = meta.story({
  args: {
    path: '/new/AliasOf',
    auth: { hasWriteAccess: true },
  },
  beforeEach({ msw }) {
    msw.use(
      http.gkb.query(() => [{ '@rid': '#111:111', '@class': 'Ontology' }, { '@rid': '#222:222', '@class': 'Ontology' }]),
      http.gkb.post('/api/aliasof', async () => {
        // delay so the in-progress (disabled) submit button always renders, which drops its focus
        await delay(100);
        return HttpResponse.json({ message: 'Failed unique constraint.' }, { status: 500 });
      }),
    );
  },
  play: async ({ canvas, step, userEvent }) => {
    await hasFinishedLoading({ canvas, step });
    await userEvent.type(canvas.getByLabelText(/source record \(out\)/i), '111');
    await userEvent.click(await screen.findByText('Ontology (#111:111)'));
    await userEvent.type(canvas.getByLabelText(/target record \(in\)/i), '222');
    await userEvent.click(await screen.findByText('Ontology (#222:222)'));
    await userEvent.click(canvas.getByText(/submit/i));
    await canvas.findByText(/Internal Server Error/, { exact: false });
  },
});

export const NewInvalidModel = meta.story({
  args: {
    path: '/new/Blargh',
    auth: { hasWriteAccess: true },
  },
});
