import type {
  ButtonHTMLAttributes,
  ComponentProps,
  HTMLAttributes,
  InputHTMLAttributes,
  LabelHTMLAttributes,
  ReactNode,
  TextareaHTMLAttributes,
} from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { toast } from 'sonner';
import { MCP_INTEGRATIONS } from '@roomote/types';

import { MCP_TOOL_CATALOG_REQUIRES_PERSONAL_CONNECTION } from '@/lib/mcp-tool-errors';

const state = vi.hoisted(() => ({
  integrationsEnabled: true,
  deploymentEnablements: [] as Array<{ mcpId: string; enabled: boolean }>,
  oauthReadiness: [{ mcpId: 'linear', status: 'ready' as const }] as Array<{
    mcpId: string;
    status: 'ready' | 'missing' | 'partial';
  }>,
  userConnections: [] as Array<{
    id?: string;
    mcpId: string;
    authStatus: string;
  }>,
  mcpTools: null as null | {
    mcpId: string;
    tools: Array<{
      name: string;
      description: string | null;
      enabled: boolean;
    }>;
  },
  mcpToolsError: null as Error | null,
  asanaConnection: null as null | {
    authStatus?: string | null;
  },
  notionConnection: null as null | {
    authStatus?: string | null;
  },
  ripplingConnection: null as null | {
    authStatus?: string | null;
  },
  granolaConnection: null as null | {
    authStatus?: string | null;
  },
  exaConnection: null as null | {
    authStatus?: string | null;
  },
  elevenLabsConnection: null as null | {
    authStatus?: string | null;
    voiceId?: string;
  },
  voiceConnection: null as null | {
    authStatus?: string | null;
    source?: 'environment' | 'connection';
    enabled?: boolean;
    voiceId?: string;
  },
  grafanaConnection: null as null | {
    authStatus?: string | null;
    baseUrl: string;
  },
  vercelConnection: null as null | {
    authStatus?: string | null;
    defaultTeamIdOrSlug?: string;
  },
  xConnection: null as null | {
    authStatus?: string | null;
  },
  isAdmin: true,
  snowflakeConnection: null as null | {
    authStatus?: string | null;
    account: string;
    username: string;
    role: string;
    warehouse?: string;
    database?: string;
  },
  linearInstallation: {
    linearOrganizationName: 'Roomote',
  } as null | { linearOrganizationName?: string },
  linearOauthSetup: {
    callbackUrl: 'https://roomote.example/api/mcp-oauth/callback',
    webhookUrl: 'https://roomote.example/api/webhooks/linear',
    manifestUrl: 'https://linear.app/settings/api/applications/new?manifest=x',
    fields: {
      clientId: {
        configured: false,
        managedByEnvironment: false,
        savedInRoomote: false,
      },
      clientSecret: {
        configured: false,
        managedByEnvironment: false,
        savedInRoomote: false,
      },
      webhookSecret: {
        configured: false,
        managedByEnvironment: false,
        savedInRoomote: false,
      },
    },
  },
  linearRedirectPath: '',
  pathname: '/integrations',
  searchParams: '',
}));

const { mutations, selectMock } = vi.hoisted(() => ({
  mutations: {
    connectLinear: vi.fn(),
    disconnectLinear: vi.fn(),
    setDeploymentEnabled: vi.fn(),
    connectMcp: vi.fn(),
    disconnectMcp: vi.fn(),
    saveAsanaConnection: vi.fn(),
    saveNotionConnection: vi.fn(),
    saveRipplingConnection: vi.fn(),
    saveGranolaConnection: vi.fn(),
    saveExaConnection: vi.fn(),
    removeExaApiKey: vi.fn(),
    saveElevenLabsConnection: vi.fn(),
    saveVoiceConnection: vi.fn(),
    previewVoice: vi.fn(),
    saveGrafanaConnection: vi.fn(),
    saveSnowflakeConnection: vi.fn(),
    saveVercelConnection: vi.fn(),
    saveXConnection: vi.fn(),
    saveLinearOauthSetup: vi.fn(),
    removeLinearOauthSetup: vi.fn(),
  },
  selectMock: {
    latestOnValueChange: null as null | ((value: string) => void),
  },
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: { queryKey?: string[]; enabled?: boolean }) => {
    void options;
    return {
      data: undefined,
      isPending: false,
      isError: false,
      isFetching: false,
      refetch: vi.fn(),
    };
  },
  useQueryClient: () => ({
    setQueryData: vi.fn(),
  }),
}));

function cloneMcpToolsData() {
  if (!state.mcpTools) {
    return null;
  }

  return {
    ...state.mcpTools,
    tools: state.mcpTools.tools.map((tool) => ({ ...tool })),
  };
}

vi.mock('next/navigation', () => ({
  usePathname: () => state.pathname,
  useSearchParams: () => new URLSearchParams(state.searchParams),
}));

vi.mock('next/link', () => ({
  default: ({
    children,
    href,
    ...props
  }: {
    children: ReactNode;
    href: string;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('@/hooks/useUser', () => ({
  useAuthorizedUser: () => ({
    isAdmin: state.isAdmin,
  }),
}));

vi.mock('@/hooks/linear', () => ({
  useLinearInstallation: () => ({
    data: state.linearInstallation,
    isPending: false,
  }),
  useConnectLinear: (redirectPath: string) => {
    state.linearRedirectPath = redirectPath;
    return {
      isPending: false,
      mutate: mutations.connectLinear,
    };
  },
  useDisconnectLinear: () => ({
    isPending: false,
    mutate: mutations.disconnectLinear,
  }),
  useLinearOauthSetup: () => ({
    data: state.linearOauthSetup,
    isPending: false,
  }),
  useSaveLinearOauthSetup: () => ({
    isPending: false,
    mutate: mutations.saveLinearOauthSetup,
  }),
  useRemoveLinearOauthSetup: () => ({
    isPending: false,
    mutate: mutations.removeLinearOauthSetup,
  }),
}));

// The approval controls are covered by the tool dialog tests; here they only
// need to stay out of the hand-rolled `@/components/system` mock's way.
vi.mock('./IntegrationToolApprovalControls', () => ({
  IntegrationToolApprovalList: <T extends { name: string }>({
    tools,
  }: {
    tools: T[];
  }) => (
    <ul aria-label="Integration tools">
      {tools.map((tool) => (
        <li key={tool.name}>{tool.name}</li>
      ))}
    </ul>
  ),
}));

vi.mock('@/hooks/useIntegrationToolAutoApprovalsExperiment', () => ({
  useIntegrationToolAutoApprovalsExperiment: () => ({
    enabled: false,
    isLoading: false,
    isUpdating: false,
    setEnabled: vi.fn(),
  }),
}));

vi.mock('@/hooks/useIntegrationToolPolicies', () => ({
  useIntegrationToolPolicies: () => ({
    isLoading: false,
    isUpdating: false,
    modes: new Map(),
    setMode: vi.fn(),
  }),
}));

vi.mock('@/hooks/mcp-connections', () => ({
  useCuratedIntegrationsAvailability: () => ({
    data: { enabled: state.integrationsEnabled },
  }),
  useDeploymentMcpEnablements: () => ({
    data: state.deploymentEnablements,
  }),
  useMcpOauthReadiness: () => ({
    data: state.oauthReadiness,
    isPending: false,
  }),
  useUserMcpConnections: () => ({
    data: state.userConnections,
    isPending: false,
  }),
  useEffectiveMcpIntegrations: () => ({
    data: MCP_INTEGRATIONS.map((integration) => {
      const enabled = state.deploymentEnablements.some(
        (entry) => entry.mcpId === integration.id && entry.enabled,
      );
      const connection = state.userConnections.find(
        (entry) => entry.mcpId === integration.id,
      );
      const oauthReadiness =
        state.oauthReadiness.find((entry) => entry.mcpId === integration.id)
          ?.status ?? 'not_required';
      return {
        id: integration.id,
        available: state.integrationsEnabled,
        enabled,
        authStatus: connection?.authStatus ?? null,
        oauthReadiness,
        status: !state.integrationsEnabled
          ? 'unavailable'
          : enabled
            ? connection?.authStatus === 'authenticated'
              ? 'connected'
              : 'needs_connection'
            : 'not_enabled',
      };
    }),
    isPending: false,
  }),
  useMcpConnectionTools: () => ({
    data: cloneMcpToolsData(),
    isPending: false,
    error: state.mcpToolsError,
    isError: state.mcpToolsError != null,
    status:
      state.mcpToolsError == null ? ('success' as const) : ('error' as const),
  }),
  useSetDeploymentMcpEnabled: () => ({
    isPending: false,
    mutate: mutations.setDeploymentEnabled,
    variables: undefined,
  }),
  useConnectMcp: () => ({
    isPending: false,
    mutate: mutations.connectMcp,
    variables: undefined,
  }),
  useDisconnectMcp: () => ({
    isPending: false,
    mutate: mutations.disconnectMcp,
    variables: undefined,
  }),
  useSaveAsanaConnection: () => ({
    isPending: false,
    mutate: mutations.saveAsanaConnection,
  }),
  useAsanaConnection: () => ({
    data: state.asanaConnection,
    isPending: false,
  }),
  useSaveNotionConnection: () => ({
    isPending: false,
    mutate: mutations.saveNotionConnection,
  }),
  useNotionConnection: () => ({
    data: state.notionConnection,
    isPending: false,
  }),
  useSaveRipplingConnection: () => ({
    isPending: false,
    mutate: mutations.saveRipplingConnection,
  }),
  useRipplingConnection: () => ({
    data: state.ripplingConnection,
    isPending: false,
  }),
  useSaveGranolaConnection: () => ({
    isPending: false,
    mutate: mutations.saveGranolaConnection,
  }),
  useGranolaConnection: () => ({
    data: state.granolaConnection,
    isPending: false,
  }),
  useSaveExaConnection: () => ({
    isPending: false,
    mutate: mutations.saveExaConnection,
  }),
  useExaConnection: () => ({
    data: state.exaConnection,
    isPending: false,
  }),
  useRemoveExaApiKey: () => ({
    isPending: false,
    mutate: mutations.removeExaApiKey,
  }),
  useSaveElevenLabsConnection: () => ({
    isPending: false,
    mutate: mutations.saveElevenLabsConnection,
  }),
  useElevenLabsConnection: () => ({
    data: state.elevenLabsConnection,
    isPending: false,
  }),
  useSaveVoiceConnection: () => ({
    isPending: false,
    mutate: mutations.saveVoiceConnection,
  }),
  usePreviewVoice: () => ({
    isPending: false,
    mutate: mutations.previewVoice,
  }),
  useVoiceConnection: () => ({
    data: state.voiceConnection,
    isPending: false,
  }),
  useSaveGrafanaConnection: () => ({
    isPending: false,
    mutate: mutations.saveGrafanaConnection,
  }),
  useGrafanaConnection: () => ({
    data: state.grafanaConnection,
    isPending: false,
  }),
  useSaveSnowflakeConnection: () => ({
    isPending: false,
    mutate: mutations.saveSnowflakeConnection,
  }),
  useSnowflakeConnection: () => ({
    data: state.snowflakeConnection,
    isPending: false,
  }),
  useSaveVercelConnection: () => ({
    isPending: false,
    mutate: mutations.saveVercelConnection,
  }),
  useVercelConnection: () => ({
    data: state.vercelConnection,
    isPending: false,
  }),
  useSaveXConnection: () => ({
    isPending: false,
    mutate: mutations.saveXConnection,
  }),
  useXConnection: () => ({
    data: state.xConnection,
    isPending: false,
  }),
}));

vi.mock('@/trpc/client', () => ({
  useTRPC: () => ({}),
}));

// Custom MCP servers are covered by their own suite; this one exercises the
// catalog cards, so stub the hook that feeds custom cards into the grids.
vi.mock('./CustomMcpServers', () => ({
  useCustomMcpServers: () => ({
    isEnabled: true,
    items: [],
    openAddDialog: vi.fn(),
    dialogs: null,
  }),
}));

vi.mock('./YourIntegrations', () => ({
  useYourIntegrations: () => ({
    items: [],
    isLoading: false,
    error: null,
    openAddDialog: vi.fn(),
    dialogs: null,
  }),
}));

vi.mock('@/components/system', () => ({
  Alert: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  AlertDescription: ({
    children,
    className,
  }: {
    children: ReactNode;
    className?: string;
  }) => (
    <div data-slot="alert-description" className={className}>
      {children}
    </div>
  ),
  AlertTitle: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Badge: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  BasicTooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  BrandIcon: ({ name }: { name: string }) => (
    <svg aria-label={name} role="img" />
  ),
  Button: ({
    children,
    asChild,
    ...props
  }: ButtonHTMLAttributes<HTMLButtonElement> & { asChild?: boolean }) =>
    asChild ? (
      children
    ) : (
      <button type="button" {...props}>
        {children}
      </button>
    ),
  Card: ({
    children,
    ...props
  }: HTMLAttributes<HTMLDivElement> & { children: ReactNode }) => (
    <div {...props}>{children}</div>
  ),
  CardContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  CardDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  CardHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  CardTitle: ({ children }: { children: ReactNode }) => <h3>{children}</h3>,
  Check: () => <svg aria-hidden="true" />,
  Copy: () => <svg aria-hidden="true" />,
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? <div>{children}</div> : null,
  DialogContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DialogDescription: ({ children }: { children: ReactNode }) => (
    <p>{children}</p>
  ),
  DialogFooter: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DialogHeader: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  Eye: () => <svg aria-hidden="true" />,
  EyeOff: () => <svg aria-hidden="true" />,
  EthernetPort: () => <svg aria-hidden="true" />,
  ExternalLink: () => <svg aria-hidden="true" />,
  Info: () => <svg aria-hidden="true" />,
  InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
  Input: ({
    secret: _secret,
    ...props
  }: InputHTMLAttributes<HTMLInputElement> & {
    secret?: boolean;
  }) => <input {...props} />,
  Label: ({ children, ...props }: LabelHTMLAttributes<HTMLLabelElement>) => (
    <label {...props}>{children}</label>
  ),
  LinearLogo: () => <svg aria-hidden="true" />,
  Pencil: () => <svg aria-hidden="true" />,
  Plus: () => <svg aria-hidden="true" data-icon="plus" />,
  Play: () => <svg aria-hidden="true" data-icon="play" />,
  PlugIcon: () => <svg aria-hidden="true" />,
  RefreshCw: ({ className }: { className?: string }) => (
    <svg aria-hidden="true" className={className} data-icon="refresh-cw" />
  ),
  Select: ({
    children,
    onValueChange,
  }: {
    children: ReactNode;
    onValueChange: (value: string) => void;
  }) => {
    selectMock.latestOnValueChange = onValueChange;
    return <div>{children}</div>;
  },
  SelectContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  SelectItem: ({
    children,
    disabled,
    value,
  }: {
    children: ReactNode;
    disabled?: boolean;
    value: string;
  }) => (
    <button
      type="button"
      disabled={disabled}
      onClick={() => selectMock.latestOnValueChange?.(value)}
    >
      {children}
    </button>
  ),
  SelectTrigger: ({
    children,
    ...props
  }: ButtonHTMLAttributes<HTMLButtonElement> & { children: ReactNode }) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  Settings2: () => <svg aria-hidden="true" data-icon="settings-2" />,
  Skeleton: ({ className }: { className?: string }) => (
    <div className={className}>loading</div>
  ),
  Spinner: () => <span>loading</span>,
  Star: () => <svg aria-hidden="true" />,
  Trash: () => <svg aria-hidden="true" />,
  Trash2: () => <svg aria-hidden="true" data-icon="trash-2" />,
  Switch: ({
    checked,
    disabled,
    onCheckedChange,
    'aria-label': ariaLabel,
  }: {
    checked: boolean;
    disabled?: boolean;
    onCheckedChange: (checked: boolean) => void;
    'aria-label'?: string;
  }) => (
    <button
      type="button"
      aria-label={ariaLabel}
      disabled={disabled}
      data-checked={checked ? 'true' : 'false'}
      onClick={() => onCheckedChange(!checked)}
    />
  ),
  Textarea: (props: TextareaHTMLAttributes<HTMLTextAreaElement>) => (
    <textarea {...props} />
  ),
  TriangleAlert: ({ className }: { className?: string }) => (
    <svg aria-hidden="true" className={className} data-icon="triangle-alert" />
  ),
  Wrench: () => <svg aria-hidden="true" data-icon="wrench" />,
  X: () => <svg aria-hidden="true" />,
}));

import {
  Integrations as ActualIntegrations,
  sortIntegrationItems,
} from './Integrations';
import { splitIntegrationItems } from './integration-card';

function Integrations(props: ComponentProps<typeof ActualIntegrations> = {}) {
  if (props.integrationIds !== undefined || props.showCatalog === false) {
    return <ActualIntegrations {...props} />;
  }

  return (
    <ActualIntegrations
      {...props}
      integrationIds={['linear', ...MCP_INTEGRATIONS.map(({ id }) => id)]}
    />
  );
}

describe('Integrations settings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(null, '', '/integrations');
    state.voiceConnection = null;
    state.deploymentEnablements = [];
    state.integrationsEnabled = true;
    state.oauthReadiness = [{ mcpId: 'linear', status: 'ready' }];
    state.userConnections = [];
    state.mcpTools = null;
    state.mcpToolsError = null;
    state.linearInstallation = {
      linearOrganizationName: 'Roomote',
    };
    state.linearRedirectPath = '';
    state.pathname = '/integrations';
    state.asanaConnection = null;
    state.notionConnection = null;
    state.ripplingConnection = null;
    state.granolaConnection = null;
    state.exaConnection = null;
    state.grafanaConnection = null;
    state.vercelConnection = null;
    state.xConnection = null;
    state.isAdmin = true;
    state.snowflakeConnection = null;
    state.searchParams = '';
    state.linearOauthSetup.fields = {
      clientId: {
        configured: false,
        managedByEnvironment: false,
        savedInRoomote: false,
      },
      clientSecret: {
        configured: false,
        managedByEnvironment: false,
        savedInRoomote: false,
      },
      webhookSecret: {
        configured: false,
        managedByEnvironment: false,
        savedInRoomote: false,
      },
    };
  });

  it('returns Linear OAuth to a service-specific integrations URL', () => {
    render(<ActualIntegrations />);

    expect(state.linearRedirectPath).toBe('/integrations?service=linear');
  });

  it('renders only requested integrations in passed order without custom servers or groups', () => {
    render(<Integrations integrationIds={['notion', 'sentry', 'linear']} />);
    expect(
      screen.getAllByRole('heading').map((heading) => heading.textContent),
    ).toEqual(['Integrations', 'Notion', 'Sentry', 'Linear']);
    expect(screen.queryByText('Add custom server')).not.toBeInTheDocument();
  });

  it('does not leak custom servers when filtered integrations are disabled', () => {
    state.integrationsEnabled = false;
    render(<Integrations integrationIds={['notion']} />);
    expect(
      screen.getByText('Integrations disabled by deployment operator'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Add custom server')).not.toBeInTheDocument();
  });

  it('preserves the embedded pathname for Linear and MCP OAuth', () => {
    state.pathname = '/sessions/setup-session';
    state.linearInstallation = null;
    render(<Integrations integrationIds={['linear', 'pylon']} />);
    expect(state.linearRedirectPath).toBe('/sessions/setup-session');
    fireEvent.click(
      screen.getByRole('button', { name: 'Connect and enable Pylon' }),
    );
    expect(mutations.connectMcp).toHaveBeenCalledWith(
      { mcpId: 'pylon', redirectTo: '/sessions/setup-session' },
      expect.any(Object),
    );
  });

  it('keeps filtered deployment configuration read-only for non-admins', () => {
    state.isAdmin = false;
    render(<Integrations integrationIds={['notion']} />);
    expect(screen.getByRole('heading', { name: 'Notion' })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Configure Notion' }),
    ).not.toBeInTheDocument();
  });

  it('clears an embedded secret on cancellation without saving', () => {
    render(<Integrations integrationIds={['notion']} />);
    fireEvent.click(screen.getByRole('button', { name: 'Configure Notion' }));
    fireEvent.change(screen.getByLabelText('Internal integration secret'), {
      target: { value: 'test-secret' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mutations.saveNotionConnection).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Configure Notion' }));
    expect(screen.getByLabelText('Internal integration secret')).toHaveValue(
      '',
    );
  });

  it('opens requested configuration directly without rendering the catalog or confirmation', async () => {
    render(
      <Integrations
        integrationIds={['notion']}
        configurationRequest={{ integrationId: 'notion', sequence: 1 }}
        showCatalog={false}
      />,
    );

    expect(
      await screen.findByRole('heading', { name: 'Connect Notion' }),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText('Internal integration secret'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Integrations' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Enable Notion?' }),
    ).not.toBeInTheDocument();
  });

  it('opens requested Linear setup directly without navigating through integration settings', async () => {
    state.pathname = '/sessions/setup-session';
    state.linearInstallation = null;
    state.oauthReadiness = [{ mcpId: 'linear', status: 'missing' }];

    render(
      <Integrations
        integrationIds={['linear']}
        configurationRequest={{ integrationId: 'linear', sequence: 1 }}
        showCatalog={false}
      />,
    );

    expect(
      await screen.findByRole('heading', { name: 'Set up Linear' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Create the app' }),
    ).toBeInTheDocument();
    expect(state.linearRedirectPath).toBe('/sessions/setup-session');
    expect(
      screen.queryByRole('heading', { name: 'Integrations' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Enable Linear?' }),
    ).not.toBeInTheDocument();
  });

  it('connects Linear right after first-time credentials are saved', async () => {
    state.pathname = '/sessions/setup-session';
    state.linearInstallation = null;
    state.oauthReadiness = [{ mcpId: 'linear', status: 'missing' }];
    mutations.saveLinearOauthSetup.mockImplementation(
      (_input: unknown, options: { onSuccess: (result: unknown) => void }) =>
        options.onSuccess({ success: true, requiresReconnect: false }),
    );

    render(
      <Integrations
        integrationIds={['linear']}
        configurationRequest={{ integrationId: 'linear', sequence: 1 }}
        showCatalog={false}
      />,
    );

    fireEvent.click(
      await screen.findByRole('button', { name: 'Save and connect' }),
    );

    expect(mutations.saveLinearOauthSetup).toHaveBeenCalled();
    expect(mutations.connectLinear).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
  });

  it('starts requested OAuth configuration from the embedded pathname', async () => {
    state.pathname = '/sessions/setup-session';

    render(
      <Integrations
        integrationIds={['pylon']}
        configurationRequest={{ integrationId: 'pylon', sequence: 1 }}
        showCatalog={false}
      />,
    );

    expect(mutations.connectMcp).toHaveBeenCalledWith(
      { mcpId: 'pylon', redirectTo: '/sessions/setup-session' },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
    expect(
      screen.queryByRole('heading', { name: 'Enable Pylon?' }),
    ).not.toBeInTheDocument();
  });

  it('reconnects an enabled integration that still needs authentication', () => {
    state.pathname = '/sessions/setup-session';
    state.deploymentEnablements = [{ mcpId: 'sentry', enabled: true }];
    state.userConnections = [{ mcpId: 'sentry', authStatus: 'pending' }];

    render(
      <Integrations
        integrationIds={['sentry']}
        configurationRequest={{ integrationId: 'sentry', sequence: 1 }}
        showCatalog={false}
      />,
    );

    expect(mutations.connectMcp).toHaveBeenCalledWith(
      { mcpId: 'sentry', redirectTo: '/sessions/setup-session' },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
    expect(toast.success).not.toHaveBeenCalledWith(
      'Sentry is already connected.',
    );
    expect(mutations.setDeploymentEnabled).not.toHaveBeenCalled();
  });

  it('uses the settings action for missing Linear OAuth setup', () => {
    state.linearInstallation = null;
    state.oauthReadiness = [{ mcpId: 'linear', status: 'missing' }];

    render(<Integrations />);

    const linearCard = screen
      .getByRole('heading', { name: 'Linear' })
      .closest('[id="integration-linear"]');

    expect(linearCard).not.toBeNull();
    expect(
      screen.getByRole('button', { name: 'Set up Linear' }),
    ).toBeInTheDocument();
    expect(
      screen
        .getByRole('button', { name: 'Set up Linear' })
        .querySelector('[data-icon="settings-2"]'),
    ).toBeInTheDocument();
  });

  it('distinguishes incomplete Linear OAuth setup for admins', () => {
    state.linearInstallation = null;
    state.oauthReadiness = [{ mcpId: 'linear', status: 'partial' }];

    render(<Integrations />);

    const linearCard = screen
      .getByRole('heading', { name: 'Linear' })
      .closest('[id="integration-linear"]');

    expect(linearCard).toHaveTextContent('Configuration incomplete.');
  });

  it('asks non-admins to contact an administrator when OAuth is unavailable', () => {
    state.isAdmin = false;
    state.linearInstallation = null;
    state.oauthReadiness = [{ mcpId: 'linear', status: 'missing' }];

    render(<Integrations />);

    expect(
      screen.getByText('Not configured. Ask an administrator to set it up.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Set up Linear' }),
    ).not.toBeInTheDocument();
  });

  it('opens the guided Linear OAuth setup for admins', () => {
    state.linearInstallation = null;
    state.oauthReadiness = [{ mcpId: 'linear', status: 'missing' }];

    render(<Integrations />);
    fireEvent.click(screen.getByRole('button', { name: 'Set up Linear' }));

    expect(
      screen.getByRole('heading', { name: 'Set up Linear' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Create the app' }),
    ).toBeInTheDocument();
    expect(screen.getByText('1', { exact: true })).toBeInTheDocument();
    expect(screen.getByText('2', { exact: true })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', {
        name: 'Create a Linear app.',
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', {
        name: 'Copy the app credentials.',
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Callback URL')).not.toBeInTheDocument();
    expect(screen.queryByText('Webhook URL')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Client ID')).toBeInTheDocument();
    expect(screen.getByLabelText('Client secret')).toBeInTheDocument();
    expect(screen.getByLabelText('Webhook signing secret')).toBeInTheDocument();
  });

  it('offers administrators configuration access after Linear is configured', () => {
    state.linearInstallation = null;
    state.oauthReadiness = [{ mcpId: 'linear', status: 'ready' }];

    render(<Integrations />);

    expect(
      screen.queryByRole('button', { name: 'Set up Linear' }),
    ).not.toBeInTheDocument();
    const configureButton = screen.getByRole('button', {
      name: 'Configure Linear',
    });
    expect(configureButton).toBeInTheDocument();
    expect(configureButton).not.toHaveTextContent('Configure');
    expect(
      screen.getByRole('button', { name: 'Connect Linear' }),
    ).toBeInTheDocument();
    expect(
      screen
        .getByRole('button', { name: 'Connect Linear' })
        .querySelector('[data-icon="plus"]'),
    ).toBeInTheDocument();
  });

  it('does not offer Linear credential configuration to non-admins', () => {
    state.isAdmin = false;

    render(<Integrations />);

    expect(
      screen.queryByRole('button', { name: 'Configure Linear' }),
    ).not.toBeInTheDocument();
  });

  it('removes saved Linear credentials after confirmation', () => {
    state.linearInstallation = null;
    state.linearOauthSetup.fields = {
      clientId: {
        configured: true,
        managedByEnvironment: false,
        savedInRoomote: true,
      },
      clientSecret: {
        configured: true,
        managedByEnvironment: false,
        savedInRoomote: true,
      },
      webhookSecret: {
        configured: true,
        managedByEnvironment: false,
        savedInRoomote: true,
      },
    };
    mutations.removeLinearOauthSetup.mockImplementation((_variables, options) =>
      options?.onSuccess?.({ success: true }),
    );

    render(<Integrations />);
    fireEvent.click(screen.getByRole('button', { name: 'Configure Linear' }));

    expect(
      screen.getByRole('heading', { name: 'Configure Linear' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Update the app credentials.' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Open Linear app creation' }),
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: 'Remove saved credentials' }),
    );
    expect(
      screen.getByRole('heading', {
        name: 'Remove saved Linear credentials?',
      }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Remove credentials' }));

    expect(mutations.removeLinearOauthSetup).toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith(
      'Saved Linear OAuth credentials removed.',
    );
  });

  it('does not offer to remove environment-managed Linear credentials', () => {
    state.linearInstallation = null;
    state.linearOauthSetup.fields = {
      clientId: {
        configured: true,
        managedByEnvironment: true,
        savedInRoomote: false,
      },
      clientSecret: {
        configured: true,
        managedByEnvironment: true,
        savedInRoomote: false,
      },
      webhookSecret: {
        configured: true,
        managedByEnvironment: true,
        savedInRoomote: false,
      },
    };

    render(<Integrations />);
    fireEvent.click(screen.getByRole('button', { name: 'Configure Linear' }));

    expect(
      screen.queryByRole('button', { name: 'Remove saved credentials' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getAllByText('Managed by the deployment environment.'),
    ).toHaveLength(3);
  });

  it('offers setup for a legacy workspace when deployment credentials are missing', () => {
    state.linearInstallation = { linearOrganizationName: 'Legacy workspace' };
    state.oauthReadiness = [{ mcpId: 'linear', status: 'missing' }];

    render(<Integrations />);

    expect(
      screen.getByRole('button', { name: 'Set up Linear' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Disable Linear' }),
    ).not.toBeInTheDocument();
  });

  it('lets administrators reconnect a configured Linear workspace', () => {
    render(<Integrations />);

    fireEvent.click(screen.getByRole('button', { name: 'Reconnect Linear' }));

    expect(mutations.connectLinear).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
  });

  it('surfaces the server error when starting Linear fails', () => {
    state.linearInstallation = null;
    mutations.connectLinear.mockImplementation((_variables, options) => {
      options?.onError?.(new Error('Linear OAuth setup changed. Try again.'));
    });

    render(<Integrations />);

    fireEvent.click(screen.getByRole('button', { name: 'Connect Linear' }));

    expect(toast.error).toHaveBeenCalledWith(
      'Linear OAuth setup changed. Try again.',
    );
  });

  it('sorts integrations alphabetically and splits enabled, configured, and available', () => {
    const sorted = sortIntegrationItems([
      { id: 'sentry', name: 'Sentry', enabled: false },
      { id: 'linear', name: 'Linear', enabled: true },
      { id: 'notion', name: 'Notion', enabled: false, configured: true },
      {
        id: 'custom-oauth',
        name: 'Custom OAuth',
        enabled: true,
        connected: false,
        configured: true,
      },
      { id: 'asana', name: 'Asana', enabled: false },
    ]);
    const grouped = splitIntegrationItems(sorted);

    expect(grouped.installed.map((item) => item.name)).toEqual(['Linear']);
    expect(grouped.configured.map((item) => item.name)).toEqual([
      'Custom OAuth',
      'Notion',
    ]);
    expect(grouped.available.map((item) => item.name)).toEqual([
      'Asana',
      'Sentry',
    ]);
  });

  it('shows only active integrations in one list', () => {
    state.linearInstallation = null;

    render(<ActualIntegrations />);

    expect(
      screen.getByRole('table', { name: 'Integrations' }),
    ).toHaveTextContent('No active integrations yet.');
    expect(screen.queryByText('Linear')).not.toBeInTheDocument();
    expect(screen.queryByText('Available')).not.toBeInTheDocument();
  });

  it('highlights a selected integration above alphabetical order', () => {
    const sorted = sortIntegrationItems(
      [
        { id: 'sentry', name: 'Sentry', enabled: false },
        { id: 'notion', name: 'Notion', enabled: false },
        { id: 'asana', name: 'Asana', enabled: false },
      ],
      'notion',
    );

    expect(sorted.map((item) => item.id)).toEqual([
      'notion',
      'asana',
      'sentry',
    ]);
  });

  it('renders active rows with icon-only actions and keeps inactive integrations in the catalog', () => {
    const { rerender } = render(<ActualIntegrations />);

    const table = screen.getByRole('table', { name: 'Integrations' });
    expect(
      screen.queryByRole('heading', { name: 'Connected' }),
    ).not.toBeInTheDocument();
    expect(within(table).getByText('Linear')).toBeInTheDocument();
    expect(within(table).queryByText('Asana')).not.toBeInTheDocument();
    expect(
      within(table).getByRole('button', { name: 'Configure Linear' }),
    ).toHaveTextContent('');
    expect(
      within(table).getByRole('button', { name: 'Remove Linear' }),
    ).toHaveTextContent('');

    rerender(
      <ActualIntegrations addRequest={{ type: 'catalog', sequence: 1 }} />,
    );
    expect(
      screen.getByRole('heading', { name: 'Add from the catalog' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Asana')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Add Asana' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Add' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Disable Linear' }),
    ).not.toBeInTheDocument();
  });

  it('shows operator policy instead of integration controls when disabled', () => {
    state.integrationsEnabled = false;

    render(<Integrations />);

    expect(
      screen.getByText('Integrations disabled by deployment operator'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Connected' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Disable Linear' }),
    ).not.toBeInTheDocument();
  });

  it('shows the empty state when curated integrations are disabled and only retained built-ins are active', () => {
    state.integrationsEnabled = false;

    render(<ActualIntegrations />);

    const table = screen.getByRole('table', { name: 'Integrations' });
    expect(
      within(table).getByText('No active integrations yet.'),
    ).toBeInTheDocument();
    expect(within(table).queryByText('Linear')).not.toBeInTheDocument();
  });

  it('connects and enables an org-scoped MCP from the integrations page', () => {
    render(<Integrations />);

    screen.getByRole('button', { name: 'Connect and enable Pylon' }).click();

    expect(mutations.connectMcp).toHaveBeenCalledWith(
      { mcpId: 'pylon', redirectTo: '/integrations' },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
  });

  it('connects and enables PostHog from the integrations page as a workspace-scoped MCP', () => {
    render(<Integrations />);

    screen.getByRole('button', { name: 'Connect and enable PostHog' }).click();

    expect(mutations.connectMcp).toHaveBeenCalledWith(
      { mcpId: 'posthog', redirectTo: '/integrations' },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
  });

  it('starts Better Stack from the workspace-scoped connect flow', () => {
    render(<Integrations />);

    screen
      .getByRole('button', { name: 'Connect and enable Better Stack' })
      .click();

    expect(mutations.connectMcp).toHaveBeenCalledWith(
      { mcpId: 'betterstack', redirectTo: '/integrations' },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
  });

  it('starts Pylon from the workspace-scoped connect flow', () => {
    render(<Integrations />);

    screen.getByRole('button', { name: 'Connect and enable Pylon' }).click();

    expect(mutations.connectMcp).toHaveBeenCalledWith(
      { mcpId: 'pylon', redirectTo: '/integrations' },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
  });

  it('starts Railway from the workspace-scoped connect flow', () => {
    render(<Integrations />);

    screen.getByRole('button', { name: 'Connect and enable Railway' }).click();

    expect(mutations.connectMcp).toHaveBeenCalledWith(
      { mcpId: 'railway', redirectTo: '/integrations' },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
  });

  it('starts Jira from the workspace-scoped connect flow', () => {
    render(<Integrations />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Connect and enable Jira' }),
    );

    expect(mutations.connectMcp).toHaveBeenCalledWith(
      { mcpId: 'jira', redirectTo: '/integrations' },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
  });

  it('starts Sentry from the workspace-scoped connect flow', () => {
    render(<Integrations />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Connect and enable Sentry' }),
    );

    expect(mutations.connectMcp).toHaveBeenCalledWith(
      { mcpId: 'sentry', redirectTo: '/integrations' },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
  });

  it('describes removing Jira after it is workspace-scoped', () => {
    state.deploymentEnablements = [{ mcpId: 'jira', enabled: true }];
    mutations.setDeploymentEnabled.mockImplementation((_variables, options) => {
      options?.onSuccess?.();
    });

    render(<Integrations />);

    fireEvent.click(screen.getByRole('button', { name: 'Disable Jira' }));

    expect(mutations.setDeploymentEnabled).toHaveBeenCalledWith(
      { mcpId: 'jira', enabled: false },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
    expect(toast.success).toHaveBeenCalledWith('Jira removed.');
  });

  it('surfaces the highlighted integration from the URL', () => {
    state.searchParams = 'highlight=sentry-mcp';

    render(<Integrations />);

    expect(
      screen
        .getByRole('heading', { name: 'Sentry' })
        .closest('[data-highlighted="true"]'),
    ).not.toBeNull();
  });

  it('shows the confirmation dialog when a highlighted integration is not enabled', () => {
    state.searchParams = 'highlight=pylon';

    render(<Integrations />);

    expect(
      screen.getByRole('heading', { name: 'Enable Pylon?' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Roomote will be able to inspect customer issues, message history, and account context.',
      ),
    ).toBeInTheDocument();
  });

  it('shows the Jira confirmation dialog copy for highlighted integrations', () => {
    state.searchParams = 'highlight=jira';

    render(<Integrations />);

    expect(
      screen.getByRole('heading', { name: 'Enable Jira?' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Roomote will be able to inspect Jira issues, workflows, and JQL search results.',
      ),
    ).toBeInTheDocument();
  });

  it('shows the monday.com confirmation dialog copy for highlighted integrations', () => {
    state.searchParams = 'highlight=monday';

    render(<Integrations />);

    expect(
      screen.getByRole('heading', { name: 'Enable monday.com?' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Roomote will be able to inspect monday.com boards, items, updates, docs, and workspace context.',
      ),
    ).toBeInTheDocument();
  });

  it('shows the Granola confirmation dialog copy for highlighted integrations', () => {
    state.searchParams = 'highlight=granola';

    render(<Integrations />);

    expect(
      screen.getByRole('heading', { name: 'Enable Granola?' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Roomote will use one deployment-wide Granola connection to browse meeting notes, transcripts, decisions, and action items.',
      ),
    ).toBeInTheDocument();
  });

  it('does not show the confirmation dialog for an enabled highlighted integration', () => {
    state.searchParams = 'highlight=sentry-mcp';
    state.deploymentEnablements = [{ mcpId: 'sentry', enabled: true }];
    state.userConnections = [
      { id: 'conn-sentry', mcpId: 'sentry', authStatus: 'authenticated' },
    ];

    render(<Integrations />);

    expect(
      screen.queryByRole('heading', { name: 'Enable Sentry?' }),
    ).not.toBeInTheDocument();
  });

  it('runs the highlighted Sentry action when the connect button is clicked', () => {
    state.searchParams = 'highlight=sentry-mcp';

    render(<Integrations />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Connect and enable Sentry' }),
    );

    expect(mutations.connectMcp).toHaveBeenCalledWith(
      { mcpId: 'sentry', redirectTo: '/integrations' },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
  });

  it('uses the Sentry MCP deep link for non-admin Slack setup prompts', () => {
    state.isAdmin = false;
    state.searchParams = 'highlight=sentry-mcp&source=slack-mcp-interrupt';

    render(<Integrations />);

    expect(
      screen.queryByRole('heading', { name: 'Enable Sentry?' }),
    ).not.toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: 'Connect and enable Sentry' }),
    );

    expect(mutations.connectMcp).toHaveBeenCalledWith(
      { mcpId: 'sentry', redirectTo: '/integrations' },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
  });

  it('does not show a deep-link dialog when the highlighted integration has no action', () => {
    state.searchParams = 'service=sentry&source=slack-mcp-interrupt';

    render(<Integrations />);

    expect(
      screen.queryByRole('heading', { name: 'Enable Sentry?' }),
    ).not.toBeInTheDocument();
    expect(
      screen
        .getByRole('heading', { name: 'Sentry' })
        .closest('[data-highlighted="true"]'),
    ).toBeNull();
  });

  it('dismisses the dialog when Not now is clicked', () => {
    state.searchParams =
      'highlight=pylon&source=slack-manager-integration-setup';
    const replaceState = vi.spyOn(window.history, 'replaceState');
    window.history.replaceState(
      null,
      '',
      '/integrations?highlight=pylon&source=slack-manager-integration-setup',
    );

    render(<Integrations />);

    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));

    expect(
      screen.queryByRole('heading', { name: 'Enable Pylon?' }),
    ).not.toBeInTheDocument();
    expect(
      screen
        .getByRole('heading', { name: 'Pylon' })
        .closest('[data-highlighted="true"]'),
    ).toBeNull();
    expect(replaceState).toHaveBeenLastCalledWith(
      null,
      '',
      '/integrations?source=slack-manager-integration-setup',
    );
  });

  it('does not restore cleared OAuth result parameters when dismissing Linear', () => {
    state.searchParams = 'service=linear&mcp=error&reason=access_denied';
    const replaceState = vi.spyOn(window.history, 'replaceState');
    state.linearInstallation = null;

    render(<Integrations />);

    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));

    expect(replaceState).toHaveBeenLastCalledWith(null, '', '/integrations');
  });

  it('shows workspace connection status for an enabled org-scoped MCP', () => {
    state.deploymentEnablements = [{ mcpId: 'pylon', enabled: true }];
    state.userConnections = [{ mcpId: 'pylon', authStatus: 'authenticated' }];

    render(<Integrations />);

    expect(
      screen.queryByRole('button', {
        name: 'Reconnect Pylon workspace account',
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(
        'Enable Pylon so this deployment can access customer issues, message history, and account context from Roomote tasks.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Connected once for everyone in your workspace.'),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Disable Pylon' }),
    ).toBeInTheDocument();
  });

  it('shows a reconnect warning with icons for an enabled org-scoped MCP that needs attention', () => {
    state.deploymentEnablements = [{ mcpId: 'sentry', enabled: true }];
    state.userConnections = [{ mcpId: 'sentry', authStatus: 'pending' }];

    render(<Integrations />);

    const sentryCard = screen
      .getByRole('heading', { name: 'Sentry' })
      .closest('[id^="integration-"]');

    expect(
      screen.getByText(
        'Connection needs attention. Reconnect it here to keep it available to the workspace.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'Reconnect Sentry workspace account',
      }),
    ).toBeInTheDocument();
    expect(
      sentryCard?.querySelector('svg[data-icon="triangle-alert"]'),
    ).not.toBeNull();
    expect(
      screen
        .getByRole('button', {
          name: 'Reconnect Sentry workspace account',
        })
        .querySelector('svg[data-icon="refresh-cw"]'),
    ).not.toBeNull();
  });

  it('opens the manage tools dialog with the tool list and no Save footer', () => {
    state.deploymentEnablements = [{ mcpId: 'sentry', enabled: true }];
    state.userConnections = [
      { id: 'conn-sentry', mcpId: 'sentry', authStatus: 'authenticated' },
    ];
    state.mcpTools = {
      mcpId: 'sentry',
      tools: [
        {
          name: 'get_sentry_resource',
          description: 'Inspect a Sentry resource',
          enabled: true,
        },
      ],
    };

    render(<Integrations />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Manage Sentry tools' }),
    );

    expect(
      screen.getByRole('heading', { name: 'Manage tools for Sentry' }),
    ).toBeInTheDocument();
    expect(screen.getByText('get_sentry_resource')).toBeInTheDocument();
    // Per-tool choices save immediately; there is no staged Save step.
    expect(
      screen.queryByRole('button', { name: 'Save changes' }),
    ).not.toBeInTheDocument();
  });

  it('links user-scoped MCP tool authentication errors to personal settings in a new tab', () => {
    state.deploymentEnablements = [{ mcpId: 'monday', enabled: true }];
    state.mcpToolsError = new Error(
      MCP_TOOL_CATALOG_REQUIRES_PERSONAL_CONNECTION,
    );

    render(<Integrations />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Manage monday.com tools' }),
    );

    const link = screen.getByRole('link', { name: 'personal settings' });

    expect(link).toHaveAttribute('href', '/settings/personal');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link.closest('[data-slot="alert-description"]')).toHaveTextContent(
      'link your monday.com account in personal settings',
    );
    expect(
      screen.queryByRole('button', { name: 'Save changes' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Cancel' }),
    ).not.toBeInTheDocument();
  });

  it('shows admin tool management for enabled user-scoped MCPs without a connection row', () => {
    state.deploymentEnablements = [{ mcpId: 'monday', enabled: true }];

    render(<Integrations />);

    expect(
      screen.getByRole('button', { name: 'Manage monday.com tools' }),
    ).toBeInTheDocument();
  });

  it('does not show duplicate tool management for Notion', () => {
    state.deploymentEnablements = [{ mcpId: 'notion', enabled: true }];
    state.userConnections = [
      { id: 'conn-notion', mcpId: 'notion', authStatus: 'authenticated' },
    ];
    state.notionConnection = { authStatus: 'authenticated' };

    render(<Integrations />);

    expect(
      screen.queryByRole('button', { name: 'Manage Notion tools' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Edit Notion connection' }),
    ).toBeInTheDocument();
  });

  it('opens the Snowflake credential dialog from the integrations page', () => {
    render(<Integrations />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Configure Snowflake' }),
    );

    expect(
      screen.getByRole('heading', { name: 'Connect Snowflake' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Account identifier')).toBeInTheDocument();
    expect(screen.getByLabelText('Private Key (PEM)')).toHaveAttribute(
      'placeholder',
      '-----BEGIN PRIVATE KEY-----',
    );
    expect(
      screen.getByLabelText('Private Key Passphrase (optional)'),
    ).toBeInTheDocument();
  });

  it('links Snowflake validation errors to each invalid field and clears corrected state', () => {
    render(<Integrations />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Configure Snowflake' }),
    );
    const submitButton = screen.getByRole('button', {
      name: 'Connect Snowflake',
    });
    submitButton.focus();
    fireEvent.click(submitButton);

    expect(submitButton).toHaveFocus();

    const invalidFields = [
      ['Account identifier', 'Account identifier is required'],
      ['Username', 'Username is required'],
      ['Role', 'Role is required'],
    ] as const;

    for (const [label, error] of invalidFields) {
      const field = screen.getByLabelText(label);
      expect(field).toHaveAttribute('aria-invalid', 'true');
      expect(field).toHaveAccessibleDescription(error);
      expect(screen.getByText(error)).toHaveAttribute('role', 'alert');
    }
    expect(mutations.saveSnowflakeConnection).not.toHaveBeenCalled();

    const accountInput = screen.getByLabelText('Account identifier');
    fireEvent.change(accountInput, {
      target: { value: 'xy12345.us-east-1' },
    });

    expect(accountInput).not.toHaveAttribute('aria-invalid');
    expect(accountInput).not.toHaveAttribute('aria-describedby');
    expect(
      screen.queryByText('Account identifier is required'),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText('Username')).toHaveAttribute(
      'aria-invalid',
      'true',
    );

    fireEvent.change(screen.getByLabelText('Username'), {
      target: { value: 'roomote_user' },
    });
    fireEvent.change(screen.getByLabelText('Role'), {
      target: { value: 'ANALYST' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Connect Snowflake' }));

    const privateKeyInput = screen.getByLabelText('Private Key (PEM)');
    expect(privateKeyInput).toHaveAttribute('aria-invalid', 'true');
    expect(privateKeyInput).toHaveAccessibleDescription(
      'Private key is required',
    );
    expect(screen.getByText('Private key is required')).toHaveAttribute(
      'role',
      'alert',
    );
    expect(mutations.saveSnowflakeConnection).not.toHaveBeenCalled();
  });

  it('opens the Asana credential dialog from the integrations page', () => {
    render(<Integrations />);

    fireEvent.click(screen.getByRole('button', { name: 'Configure Asana' }));

    const accessTokenInput = screen.getByLabelText('Asana Access Token');

    expect(
      screen.getByRole('heading', { name: 'Connect Asana' }),
    ).toBeInTheDocument();
    expect(accessTokenInput).toBeInTheDocument();
    expect(accessTokenInput.tagName).toBe('INPUT');
    expect(
      screen.getByText(
        /Works with both Personal Access Tokens and Service Account tokens/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'app.asana.com/0/my-apps' }),
    ).toHaveAttribute('href', 'https://app.asana.com/0/my-apps');
  });

  it('opens the Notion internal integration dialog with page-sharing guidance', () => {
    render(<Integrations />);

    fireEvent.click(screen.getByRole('button', { name: 'Configure Notion' }));

    expect(
      screen.getByRole('heading', { name: 'Connect Notion' }),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText('Internal integration secret'),
    ).toHaveAttribute('type', 'password');
    expect(
      screen.getByText(
        /share only the approved pages or data sources with it/i,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /choose its read, update, insert, and comment capabilities/i,
      ),
    ).toBeInTheDocument();
  });

  it('opens the Rippling HRIS dialog with secure roster guidance', () => {
    render(<Integrations />);

    fireEvent.click(screen.getByRole('button', { name: 'Configure Rippling' }));

    expect(
      screen.getByRole('heading', { name: 'Connect Rippling' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('API token')).toHaveAttribute(
      'type',
      'password',
    );
    expect(
      screen.getByText(/workers.read and the user, department, team/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/never sent to agents/i)).toBeInTheDocument();
  });

  it('lets admins replace a legacy Notion OAuth connection in place', () => {
    state.deploymentEnablements = [{ mcpId: 'notion', enabled: true }];
    state.userConnections = [
      { id: 'conn-notion', mcpId: 'notion', authStatus: 'authenticated' },
    ];
    state.notionConnection = null;

    render(<Integrations />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Edit Notion connection' }),
    );

    expect(
      screen.getByRole('heading', { name: 'Connect Notion' }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Connect Notion' }));

    const secretInput = screen.getByLabelText('Internal integration secret');
    expect(secretInput).toHaveAttribute('aria-invalid', 'true');
    expect(secretInput).toHaveAccessibleDescription(
      'Internal integration secret is required',
    );
    expect(
      screen.getByText('Internal integration secret is required'),
    ).toHaveAttribute('role', 'alert');
    expect(mutations.saveNotionConnection).not.toHaveBeenCalled();
  });

  it('opens the Grafana credential dialog from the integrations page', () => {
    render(<Integrations />);

    fireEvent.click(screen.getByRole('button', { name: 'Configure Grafana' }));

    expect(
      screen.getByRole('heading', { name: 'Connect Grafana' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Grafana URL')).toBeInTheDocument();
    expect(
      screen.getByLabelText('Grafana Service Account Token'),
    ).toBeInTheDocument();
  });

  it('opens the Granola API-key dialog with deployment access guidance', () => {
    render(<Integrations />);

    fireEvent.click(screen.getByRole('button', { name: 'Configure Granola' }));

    expect(
      screen.getByRole('heading', { name: 'Connect Granola' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Granola API Key')).toBeInTheDocument();
    expect(
      screen.getByText(
        /We strongly recommend a Granola workspace API key\. Workspace keys can read public notes and spaces where "Allow Granola API access" is enabled\./,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'You can also use a personal API key with Public notes selected and Personal notes left unchecked.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Store a Granola API key for this deployment. The secret stays encrypted server-side.',
      ),
    ).toBeInTheDocument();
  });

  it('opens the Exa API-key dialog with secure deployment guidance', () => {
    render(<Integrations />);

    fireEvent.click(screen.getByRole('button', { name: 'Add Exa API key' }));

    expect(
      screen.getByRole('heading', { name: 'Add Exa API key' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Exa API Key')).toBeInTheDocument();
    expect(
      screen.getByText(/The key stays encrypted server-side/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Exa Agent runs are usage-based/),
    ).toBeInTheDocument();
    expect(screen.getByText(/free keyless access/)).toBeInTheDocument();
  });

  it('submits an Asana token from the dialog', () => {
    render(<Integrations />);

    fireEvent.click(screen.getByRole('button', { name: 'Configure Asana' }));
    fireEvent.change(screen.getByLabelText('Asana Access Token'), {
      target: { value: 'asana-secret-token' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Connect Asana' }));

    expect(mutations.saveAsanaConnection).toHaveBeenCalledWith(
      {
        accessToken: 'asana-secret-token',
      },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
  });

  it('submits a Notion internal integration secret', () => {
    render(<Integrations />);

    fireEvent.click(screen.getByRole('button', { name: 'Configure Notion' }));
    fireEvent.change(screen.getByLabelText('Internal integration secret'), {
      target: { value: 'ntn_restricted-secret' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Connect Notion' }));

    expect(mutations.saveNotionConnection).toHaveBeenCalledWith(
      { internalIntegrationSecret: 'ntn_restricted-secret' },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
  });

  it('submits a Grafana connection from the dialog', () => {
    render(<Integrations />);

    fireEvent.click(screen.getByRole('button', { name: 'Configure Grafana' }));
    fireEvent.change(screen.getByLabelText('Grafana URL'), {
      target: { value: 'https://grafana.example.com/' },
    });
    fireEvent.change(screen.getByLabelText('Grafana Service Account Token'), {
      target: { value: 'glsa_secret' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Connect Grafana' }));

    expect(mutations.saveGrafanaConnection).toHaveBeenCalledWith(
      {
        baseUrl: 'https://grafana.example.com',
        serviceAccountToken: 'glsa_secret',
      },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
  });

  it('submits a trimmed Granola API key from the dialog', () => {
    render(<Integrations />);

    fireEvent.click(screen.getByRole('button', { name: 'Configure Granola' }));
    fireEvent.change(screen.getByLabelText('Granola API Key'), {
      target: { value: '  granola-secret-key  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Connect Granola' }));

    expect(mutations.saveGranolaConnection).toHaveBeenCalledWith(
      {
        apiKey: 'granola-secret-key',
      },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
  });

  it.each([
    {
      integration: 'Asana',
      inputLabel: 'Asana Access Token',
      requiredMessage: 'Access token is required',
      saveMutation: mutations.saveAsanaConnection,
    },
    {
      integration: 'Notion',
      inputLabel: 'Internal integration secret',
      requiredMessage: 'Internal integration secret is required',
      saveMutation: mutations.saveNotionConnection,
    },
    {
      integration: 'Rippling',
      inputLabel: 'API token',
      requiredMessage: 'API token is required',
      saveMutation: mutations.saveRipplingConnection,
    },
    {
      integration: 'Granola',
      inputLabel: 'Granola API Key',
      requiredMessage: 'API key is required',
      saveMutation: mutations.saveGranolaConnection,
    },
    {
      integration: 'X',
      inputLabel: 'X App-only Bearer Token',
      requiredMessage: 'Bearer token is required',
      saveMutation: mutations.saveXConnection,
    },
  ])(
    'rejects a whitespace-only $integration credential before saving',
    ({ integration, inputLabel, requiredMessage, saveMutation }) => {
      render(<Integrations />);

      fireEvent.click(
        screen.getByRole('button', { name: `Configure ${integration}` }),
      );
      fireEvent.change(screen.getByLabelText(inputLabel), {
        target: { value: '   ' },
      });
      fireEvent.click(
        screen.getByRole('button', { name: `Connect ${integration}` }),
      );

      expect(screen.getByText(requiredMessage)).toBeInTheDocument();
      expect(saveMutation).not.toHaveBeenCalled();
    },
  );

  it('submits a trimmed Exa API key from the dialog', () => {
    render(<Integrations />);

    fireEvent.click(screen.getByRole('button', { name: 'Add Exa API key' }));
    fireEvent.change(screen.getByLabelText('Exa API Key'), {
      target: { value: '  exa-secret-key  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add API key' }));

    expect(mutations.saveExaConnection).toHaveBeenCalledWith(
      { apiKey: 'exa-secret-key' },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
  });

  it('keeps Exa off by default and enables keyless access explicitly', () => {
    render(<Integrations />);

    expect(
      screen.getByText(
        'Disabled. Enable Exa for free keyless search, or add a deployment API key.',
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Enable Exa' }));

    expect(mutations.setDeploymentEnabled).toHaveBeenCalledWith(
      { mcpId: 'exa', enabled: true },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
    expect(mutations.saveExaConnection).not.toHaveBeenCalled();
  });

  it('shows authenticated Exa separately and removes only its API key', () => {
    state.deploymentEnablements = [{ mcpId: 'exa', enabled: true }];
    state.userConnections = [{ mcpId: 'exa', authStatus: 'authenticated' }];
    state.exaConnection = { authStatus: 'authenticated' };

    render(<Integrations />);

    expect(
      screen.getByText(
        'Enabled with a deployment API key. Exa Agent is available and usage-based.',
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Exa API key' }));
    expect(
      screen.getByText(/continue with free keyless access/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove key' }));

    expect(mutations.removeExaApiKey).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
    expect(mutations.setDeploymentEnabled).not.toHaveBeenCalled();
  });

  it('keeps a disabled Exa API key configurable from the catalog', () => {
    state.userConnections = [{ mcpId: 'exa', authStatus: 'authenticated' }];
    state.exaConnection = { authStatus: 'authenticated' };

    render(
      <ActualIntegrations addRequest={{ type: 'catalog', sequence: 1 }} />,
    );

    expect(
      screen.getByRole('button', { name: 'Edit Exa API key' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Remove Exa API key' }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Exa API key' }));

    expect(
      screen.getByRole('heading', { name: 'Edit Exa API key' }),
    ).toBeInTheDocument();
  });

  it('labels enabled keyless Exa without advertising Exa Agent', () => {
    state.deploymentEnablements = [{ mcpId: 'exa', enabled: true }];

    render(<ActualIntegrations />);

    expect(
      screen.getByText(
        'Enabled with free keyless access. Exa rate limits apply, and Exa Agent is unavailable.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(
        'Enable Exa so your agents can search and fetch the web, with an optional API key for multi-step research from Roomote tasks',
      ),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Remove Exa' }),
    ).toBeInTheDocument();
  });

  it('leaves the details column empty instead of falling back to descriptions', () => {
    render(<ActualIntegrations />);

    expect(
      screen.queryByText(
        'Enable Linear so this deployment can route issue context and task entry through it.',
      ),
    ).not.toBeInTheDocument();
  });

  it('shows Asana connected controls and supports editing', () => {
    state.deploymentEnablements = [{ mcpId: 'asana', enabled: true }];
    state.userConnections = [
      {
        mcpId: 'asana',
        authStatus: 'authenticated',
      },
    ];
    state.asanaConnection = {
      authStatus: 'authenticated',
    };

    render(<Integrations />);

    expect(
      screen.getByRole('button', { name: 'Edit Asana connection' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Disconnect Asana' }),
    ).toBeInTheDocument();

    const asanaCard = screen
      .getByRole('heading', { name: 'Asana' })
      .closest('#integration-asana');
    expect(asanaCard).not.toBeNull();
    expect(
      within(asanaCard as HTMLElement)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual(['Disconnect Asana', 'Edit Asana connection']);

    fireEvent.click(
      screen.getByRole('button', { name: 'Edit Asana connection' }),
    );

    expect(
      screen.getByRole('heading', { name: 'Edit Asana' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Asana Access Token')).toHaveValue('');
    expect(
      screen.getByText('Leave blank to keep the existing token.'),
    ).toBeInTheDocument();
  });

  it('keeps the Asana card read-only for non-admins when disconnected', () => {
    state.isAdmin = false;

    render(<Integrations />);

    expect(
      screen.queryByRole('button', { name: 'Configure Asana' }),
    ).not.toBeInTheDocument();
    expect(screen.getByText('Asana')).toBeInTheDocument();
  });

  it('keeps the Asana card read-only for non-admins when connected', () => {
    state.isAdmin = false;
    state.deploymentEnablements = [{ mcpId: 'asana', enabled: true }];
    state.userConnections = [
      {
        mcpId: 'asana',
        authStatus: 'authenticated',
      },
    ];

    render(<Integrations />);

    expect(
      screen.queryByRole('button', { name: 'Edit Asana connection' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Disconnect Asana' }),
    ).not.toBeInTheDocument();
  });

  it('shows Grafana connected controls and supports editing', () => {
    state.deploymentEnablements = [{ mcpId: 'grafana', enabled: true }];
    state.userConnections = [
      {
        mcpId: 'grafana',
        authStatus: 'authenticated',
      },
    ];
    state.grafanaConnection = {
      authStatus: 'authenticated',
      baseUrl: 'https://acme.grafana.net',
    };

    render(<Integrations />);

    expect(
      screen.getByRole('button', { name: 'Edit Grafana connection' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Disconnect Grafana' }),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: 'Edit Grafana connection' }),
    );

    expect(
      screen.getByRole('heading', { name: 'Edit Grafana' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Grafana URL')).toHaveValue(
      'https://acme.grafana.net',
    );
    expect(screen.getByLabelText('Grafana Service Account Token')).toHaveValue(
      '',
    );
    expect(
      screen.getByText('Leave blank to keep the existing token.'),
    ).toBeInTheDocument();
  });

  it('shows native Granola connected controls and supports editing', () => {
    state.deploymentEnablements = [{ mcpId: 'granola', enabled: true }];
    state.userConnections = [
      {
        mcpId: 'granola',
        authStatus: 'authenticated',
      },
    ];
    state.granolaConnection = {
      authStatus: 'authenticated',
    };

    render(<Integrations />);

    const granolaCard = screen
      .getByRole('heading', { name: 'Granola' })
      .closest('#integration-granola');
    expect(granolaCard).not.toBeNull();
    expect(
      within(granolaCard as HTMLElement)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual(['Disconnect Granola', 'Edit Granola connection']);
    expect(
      screen.queryByRole('button', { name: 'Manage Granola tools' }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Disconnect Granola' }));
    expect(mutations.disconnectMcp).toHaveBeenCalledWith(
      { mcpId: 'granola' },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );

    fireEvent.click(
      screen.getByRole('button', { name: 'Edit Granola connection' }),
    );

    expect(
      screen.getByRole('heading', { name: 'Edit Granola' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Granola API Key')).toHaveValue('');
    expect(
      screen.getByText('Leave blank to keep the existing API key.'),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(mutations.saveGranolaConnection).toHaveBeenCalledWith(
      { apiKey: '' },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
  });

  it('opens the Vercel credential dialog from the integrations page', () => {
    render(<Integrations />);

    fireEvent.click(screen.getByRole('button', { name: 'Configure Vercel' }));

    expect(
      screen.getByRole('heading', { name: 'Connect Vercel' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Vercel Access Token')).toBeInTheDocument();
    expect(
      screen.getByLabelText('Default Team ID or Slug (optional)'),
    ).toBeInTheDocument();
  });

  it('submits a Vercel token from the dialog', () => {
    render(<Integrations />);

    fireEvent.click(screen.getByRole('button', { name: 'Configure Vercel' }));
    fireEvent.change(screen.getByLabelText('Vercel Access Token'), {
      target: { value: 'vercel_secret' },
    });
    fireEvent.change(
      screen.getByLabelText('Default Team ID or Slug (optional)'),
      {
        target: { value: 'acme-team' },
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Connect Vercel' }));

    expect(mutations.saveVercelConnection).toHaveBeenCalledWith(
      {
        accessToken: 'vercel_secret',
        defaultTeamIdOrSlug: 'acme-team',
      },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
  });

  it('shows Vercel connected controls and supports editing', () => {
    state.deploymentEnablements = [{ mcpId: 'vercel', enabled: true }];
    state.userConnections = [
      {
        mcpId: 'vercel',
        authStatus: 'authenticated',
      },
    ];
    state.vercelConnection = {
      authStatus: 'authenticated',
      defaultTeamIdOrSlug: 'team_123',
    };

    render(<Integrations />);

    expect(
      screen.getByRole('button', { name: 'Edit Vercel connection' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Disconnect Vercel' }),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: 'Edit Vercel connection' }),
    );

    expect(
      screen.getByRole('heading', { name: 'Edit Vercel' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Vercel Access Token')).toHaveValue('');
    expect(
      screen.getByLabelText('Default Team ID or Slug (optional)'),
    ).toHaveValue('team_123');
    expect(
      screen.getByText('Leave blank to keep the existing token.'),
    ).toBeInTheDocument();
  });

  it('submits an X bearer token from the dialog', () => {
    render(<Integrations />);

    fireEvent.click(screen.getByRole('button', { name: 'Configure X' }));

    expect(
      screen.getByRole('heading', { name: 'Connect X' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'console.x.com' })).toHaveAttribute(
      'href',
      'https://console.x.com/',
    );

    fireEvent.change(screen.getByLabelText('X App-only Bearer Token'), {
      target: { value: 'AAAA-x-app-only-token' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Connect X' }));

    expect(mutations.saveXConnection).toHaveBeenCalledWith(
      {
        bearerToken: 'AAAA-x-app-only-token',
      },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
  });

  it('shows X connected controls and supports editing', () => {
    state.deploymentEnablements = [{ mcpId: 'x', enabled: true }];
    state.userConnections = [
      {
        mcpId: 'x',
        authStatus: 'authenticated',
      },
    ];
    state.xConnection = {
      authStatus: 'authenticated',
    };

    render(<Integrations />);

    expect(
      screen.getByRole('button', { name: 'Edit X connection' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Disconnect X' }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit X connection' }));

    expect(screen.getByRole('heading', { name: 'Edit X' })).toBeInTheDocument();
    expect(screen.getByLabelText('X App-only Bearer Token')).toHaveValue('');
    expect(
      screen.getByText('Leave blank to keep the existing token.'),
    ).toBeInTheDocument();
  });

  it('keeps the Vercel card read-only for non-admins', () => {
    state.isAdmin = false;

    render(<Integrations />);

    expect(
      screen.queryByRole('button', { name: 'Configure Vercel' }),
    ).not.toBeInTheDocument();
    expect(screen.getByText('Vercel')).toBeInTheDocument();
  });

  it('submits Snowflake key pair credentials from the dialog', () => {
    render(<Integrations />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Configure Snowflake' }),
    );
    fireEvent.change(screen.getByLabelText('Account identifier'), {
      target: { value: 'xy12345.us-east-1' },
    });
    fireEvent.change(screen.getByLabelText('Username'), {
      target: { value: 'roomote_user' },
    });
    fireEvent.change(screen.getByLabelText('Private Key (PEM)'), {
      target: {
        value: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----',
      },
    });
    fireEvent.change(
      screen.getByLabelText('Private Key Passphrase (optional)'),
      {
        target: { value: 'pem-passphrase' },
      },
    );
    expect(
      screen.getByLabelText('Private Key Passphrase (optional)'),
    ).toHaveAttribute('type', 'password');
    fireEvent.change(screen.getByLabelText('Role'), {
      target: { value: 'ANALYST' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Connect Snowflake' }));

    expect(mutations.saveSnowflakeConnection).toHaveBeenCalledWith(
      {
        account: 'xy12345.us-east-1',
        username: 'roomote_user',
        privateKey:
          '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----',
        privateKeyPassphrase: 'pem-passphrase',
        role: 'ANALYST',
      },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
  });

  it('submits Snowflake key pair credentials without warehouse or database fields', () => {
    render(<Integrations />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Configure Snowflake' }),
    );
    fireEvent.change(screen.getByLabelText('Account identifier'), {
      target: { value: 'xy12345.us-east-1' },
    });
    fireEvent.change(screen.getByLabelText('Username'), {
      target: { value: 'roomote_user' },
    });
    fireEvent.change(screen.getByLabelText('Private Key (PEM)'), {
      target: {
        value: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----',
      },
    });
    fireEvent.change(screen.getByLabelText('Role'), {
      target: { value: 'ANALYST' },
    });
    expect(screen.queryByLabelText('Warehouse')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Database')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Connect Snowflake' }));

    expect(mutations.saveSnowflakeConnection).toHaveBeenCalledWith(
      {
        account: 'xy12345.us-east-1',
        username: 'roomote_user',
        privateKey:
          '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----',
        privateKeyPassphrase: '',
        role: 'ANALYST',
      },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
  });

  it('shows Snowflake connected controls without status copy and supports editing', () => {
    state.deploymentEnablements = [{ mcpId: 'snowflake', enabled: true }];
    state.userConnections = [
      {
        mcpId: 'snowflake',
        authStatus: 'authenticated',
      },
    ];
    state.snowflakeConnection = {
      authStatus: 'authenticated',
      account: 'xy12345.us-east-1',
      username: 'roomote_user',
      role: 'ANALYST',
      warehouse: 'COMPUTE_WH',
      database: 'ROOMOTE',
    };

    render(<Integrations />);

    expect(
      screen.queryByText('Connected to xy12345.us-east-1 with role ANALYST.'),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Edit Snowflake connection' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Disconnect Snowflake' }),
    ).toBeInTheDocument();

    const snowflakeCard = screen
      .getByRole('heading', { name: 'Snowflake' })
      .closest('#integration-snowflake');
    expect(snowflakeCard).not.toBeNull();
    expect(
      within(snowflakeCard as HTMLElement)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual(['Disconnect Snowflake', 'Edit Snowflake connection']);

    fireEvent.click(
      screen.getByRole('button', { name: 'Edit Snowflake connection' }),
    );

    expect(
      screen.getByRole('heading', { name: 'Edit Snowflake' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Account identifier')).toHaveValue(
      'xy12345.us-east-1',
    );
    expect(screen.getByLabelText('Private Key (PEM)')).toHaveValue('');
    expect(
      screen.getByLabelText('Private Key Passphrase (optional)'),
    ).toHaveValue('');
    expect(screen.getByLabelText('Role')).toHaveValue('ANALYST');
    expect(
      screen.getByText('Leave blank to keep the existing private key.'),
    ).toBeInTheDocument();
  });

  it('keeps the tool list when the list rerenders', () => {
    state.deploymentEnablements = [{ mcpId: 'sentry', enabled: true }];
    state.userConnections = [
      { id: 'conn-sentry', mcpId: 'sentry', authStatus: 'authenticated' },
    ];
    state.mcpTools = {
      mcpId: 'sentry',
      tools: [
        {
          name: 'get_sentry_resource',
          description: 'Inspect a Sentry resource',
          enabled: true,
        },
        {
          name: 'search_events',
          description: 'Search events',
          enabled: false,
        },
      ],
    };

    const { rerender } = render(<Integrations />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Manage Sentry tools' }),
    );
    rerender(<Integrations />);

    expect(
      screen.getByRole('heading', { name: 'Manage tools for Sentry' }),
    ).toBeInTheDocument();
    expect(screen.getByText('get_sentry_resource')).toBeInTheDocument();
    expect(screen.getByText('search_events')).toBeInTheDocument();
  });

  it('lets an admin store a voice key from the Voice card', async () => {
    state.isAdmin = true;
    state.deploymentEnablements = [];
    state.userConnections = [];

    render(<Integrations />);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Configure Voice' }),
    );
    const input = await screen.findByLabelText('OpenAI API Key');
    fireEvent.change(input, { target: { value: '  sk-voice-123  ' } });
    fireEvent.submit(input.closest('form') as HTMLFormElement);

    expect(mutations.saveVoiceConnection).toHaveBeenCalledWith(
      { apiKey: 'sk-voice-123', voiceId: 'marin' },
      expect.anything(),
    );
  });

  it('preserves the saved voice and previews another supported option', async () => {
    state.isAdmin = true;
    state.deploymentEnablements = [{ mcpId: 'voice', enabled: true }];
    state.userConnections = [
      { id: 'voice-1', mcpId: 'voice', authStatus: 'authenticated' },
    ];
    state.voiceConnection = {
      authStatus: 'authenticated',
      source: 'connection',
      voiceId: 'cedar',
    };

    render(<Integrations />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Edit Voice connection' }),
    );

    expect(screen.getByRole('button', { name: 'Cedar' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Coral' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Preview Coral voice' }),
    );

    expect(mutations.previewVoice).toHaveBeenCalledWith(
      { apiKey: '', voiceId: 'coral' },
      expect.anything(),
    );
  });

  it('shows environment-keyed Voice as connected with a deployment-level off switch', async () => {
    state.isAdmin = true;
    state.deploymentEnablements = [];
    state.userConnections = [];
    state.voiceConnection = {
      authStatus: 'authenticated',
      source: 'environment',
    };
    mutations.setDeploymentEnabled.mockImplementation((_variables, options) => {
      options?.onSuccess?.();
    });

    render(<ActualIntegrations />);

    expect(await screen.findByText('Voice')).toBeInTheDocument();
    // The key is not the admin's to edit, and where it came from is not
    // something the card needs to say.
    expect(
      screen.queryByText(/R_VOICE_OPENAI_API_KEY/),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Disconnect Voice' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Configure Voice' }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Remove Voice' }));

    expect(
      screen.getByRole('heading', { name: 'Remove Voice?' }),
    ).toBeInTheDocument();
    expect(mutations.setDeploymentEnabled).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));

    expect(mutations.setDeploymentEnabled).toHaveBeenCalledWith(
      { mcpId: 'voice', enabled: false },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
    expect(toast.success).toHaveBeenCalledWith('Voice removed.');
  });

  it('lets an admin turn environment-keyed Voice back on after disabling it', async () => {
    state.isAdmin = true;
    state.deploymentEnablements = [{ mcpId: 'voice', enabled: false }];
    state.userConnections = [];
    state.voiceConnection = {
      authStatus: 'authenticated',
      source: 'environment',
      enabled: false,
    };

    render(
      <ActualIntegrations addRequest={{ type: 'catalog', sequence: 1 }} />,
    );

    expect(
      await screen.findByRole('heading', { name: 'Add from the catalog' }),
    ).toBeInTheDocument();
    const voiceCatalogRow = screen.getByText('Voice').parentElement
      ?.parentElement as HTMLElement;

    fireEvent.click(
      within(voiceCatalogRow).getByRole('button', { name: 'Add Voice' }),
    );

    expect(mutations.setDeploymentEnabled).toHaveBeenCalledWith(
      { mcpId: 'voice', enabled: true },
      expect.anything(),
    );
  });

  it('gives members no switch on environment-keyed Voice', async () => {
    state.isAdmin = false;
    state.deploymentEnablements = [];
    state.userConnections = [];
    state.voiceConnection = {
      authStatus: 'authenticated',
      source: 'environment',
    };

    render(<Integrations />);

    expect(
      screen.queryByRole('button', { name: 'Disable Voice' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Enable Voice' }),
    ).not.toBeInTheDocument();
  });
});
