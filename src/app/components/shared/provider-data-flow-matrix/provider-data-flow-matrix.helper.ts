import { ServiceNames } from '@sports-alliance/sports-lib';
import {
  ACTIVITY_SYNC_ROUTES,
  type ActivitySyncRouteId,
} from '@shared/activity-sync-routes';
import { isActivitySyncRouteUIDAllowlisted } from '@shared/activity-sync-rollout';
import {
  ROUTE_DELIVERY_SYNC_ROUTES,
  type RouteDeliverySyncRouteId,
} from '@shared/route-delivery-sync-routes';
import { isRouteDeliverySyncRouteUIDAllowlisted } from '@shared/route-delivery-sync-rollout';
import { getProviderDisplayName } from '@shared/provider-presentation';

export type ProviderServiceSectionId = 'suunto' | 'garmin' | 'coros' | 'wahoo' | 'googleHealth';

export type ProviderDataFlowToolId = 'routes' | 'auto-sync' | 'activity-sync';

export type ProviderDataFlowActivityDestination = Exclude<ProviderServiceSectionId, 'garmin' | 'googleHealth'>;

export type ProviderDataFlowRouteKind = 'activity' | 'route';

export type ProviderDataFlowRouteState = 'available' | 'active' | 'checking' | 'attention';

export interface ProviderDataFlowToolLaunch {
  tool: ProviderDataFlowToolId;
  title: string;
  activitySyncDestination?: ProviderDataFlowActivityDestination;
}

export interface ProviderDataFlowMatrixRoute extends ProviderDataFlowToolLaunch {
  id: string;
  kind: ProviderDataFlowRouteKind;
  state: ProviderDataFlowRouteState;
  missingPermission?: string;
  sourceSection: ProviderServiceSectionId;
}

export interface ProviderDataFlowMatrixCell {
  id: string;
  destinationServiceName: ServiceNames;
  destinationLabel: string;
  destinationConnected: boolean;
  routes: ProviderDataFlowMatrixRoute[];
}

export interface ProviderDataFlowMatrixRow {
  sourceServiceName: ServiceNames;
  sourceLabel: string;
  sourceConnected: boolean;
  cells: ProviderDataFlowMatrixCell[];
}

export interface ProviderDataFlowSummary {
  connectedServiceCount: number;
  checkingServiceCount: number;
  matrixRows: readonly ProviderDataFlowMatrixRow[];
}

/** Connected, allowed recorded-activity paths suitable for an explicit saved-file send. */
export function firstTransferOptions(rows: readonly ProviderDataFlowMatrixRow[]) {
  return rows.filter(row => row.sourceConnected).flatMap(row =>
    row.cells.filter(cell => cell.destinationConnected).flatMap(cell =>
      cell.routes.flatMap(route => {
        const destination = route.activitySyncDestination;

        if (route.kind !== 'activity' || !destination || route.state === 'checking' || route.state === 'attention') return [];

        return [{ id: route.id, source: row.sourceServiceName, destination, label: row.sourceLabel + ' → ' + cell.destinationLabel }];
      })));
}

type RouteEnabledSetting = { enabled?: boolean } | undefined;

export interface BuildProviderDataFlowSummaryOptions {
  uid: string;
  serviceConnectionState: Record<ProviderServiceSectionId, boolean>;
  checkingServices?: ReadonlySet<ProviderServiceSectionId>;
  garminRouteDeliveryReady?: boolean;
  garminActivityExportGranted?: boolean;
  activityRouteSettings?: Partial<Record<ActivitySyncRouteId, RouteEnabledSetting>>;
  routeDeliverySettings?: Partial<Record<RouteDeliverySyncRouteId, RouteEnabledSetting>>;
}

export const PROVIDER_SECTION_BY_SERVICE: Record<ServiceNames, ProviderServiceSectionId> = {
  [ServiceNames.GarminAPI]: 'garmin',
  [ServiceNames.SuuntoApp]: 'suunto',
  [ServiceNames.COROSAPI]: 'coros',
  [ServiceNames.WahooAPI]: 'wahoo',
  [ServiceNames.GoogleHealthAPI]: 'googleHealth',
};

const PROVIDER_DATA_FLOW_SERVICES: readonly ServiceNames[] = [
  ServiceNames.GarminAPI,
  ServiceNames.SuuntoApp,
  ServiceNames.COROSAPI,
  ServiceNames.WahooAPI,
];

const DISCONNECTED_PROVIDER_STATE: Record<ProviderServiceSectionId, boolean> = {
  garmin: false,
  suunto: false,
  coros: false,
  wahoo: false,
  googleHealth: false,
};

export function createEmptyProviderDataFlowSummary(): ProviderDataFlowSummary {
  return {
    connectedServiceCount: 0,
    checkingServiceCount: 0,
    matrixRows: [],
  };
}

export function buildProviderDataFlowSummary(
  options: BuildProviderDataFlowSummaryOptions,
): ProviderDataFlowSummary {
  const matrixRows = PROVIDER_DATA_FLOW_SERVICES.map((sourceServiceName) => ({
    sourceServiceName,
    sourceLabel: getProviderDisplayName(sourceServiceName, 'source'),
    sourceConnected: options.serviceConnectionState[PROVIDER_SECTION_BY_SERVICE[sourceServiceName]],
    cells: PROVIDER_DATA_FLOW_SERVICES.map((destinationServiceName) => ({
      id: `${sourceServiceName}-to-${destinationServiceName}`,
      destinationServiceName,
      destinationLabel: getProviderDisplayName(destinationServiceName, 'destination'),
      destinationConnected: options.serviceConnectionState[PROVIDER_SECTION_BY_SERVICE[destinationServiceName]],
      routes: [],
    })),
  }));

  const matrixCellByRoute = new Map<string, ProviderDataFlowMatrixCell>();

  for (const row of matrixRows) {
    for (const cell of row.cells) {
      matrixCellByRoute.set(cell.id, cell);
    }
  }

  const addRoute = (
    id: string,
    kind: ProviderDataFlowRouteKind,
    sourceServiceName: ServiceNames,
    destinationServiceName: ServiceNames,
    enabled: boolean,
  ): void => {
    const cell = matrixCellByRoute.get(`${sourceServiceName}-to-${destinationServiceName}`);

    if (!cell) {
      return;
    }

    const sourceSection = PROVIDER_SECTION_BY_SERVICE[sourceServiceName];
    const destinationSection = PROVIDER_SECTION_BY_SERVICE[destinationServiceName];
    const sourceConnected = options.serviceConnectionState[sourceSection];
    const destinationConnected = options.serviceConnectionState[destinationSection];
    const connected = sourceConnected && destinationConnected;
    const sourceChecking = options.checkingServices?.has(sourceSection);
    const destinationChecking = options.checkingServices?.has(destinationSection);
    const needsConnection = (!sourceConnected && !sourceChecking) || (!destinationConnected && !destinationChecking);

    const checkingPermission = connected && kind === 'route' && destinationSection === 'garmin'
      && options.garminRouteDeliveryReady === undefined;

    let missingPermission: string | undefined;

    if (enabled && connected) {
      if (kind === 'activity' && sourceSection === 'garmin' && options.garminActivityExportGranted === false) {
        missingPermission = 'Activity Export';
      } else if (kind === 'route' && destinationSection === 'garmin' && options.garminRouteDeliveryReady === false) {
        missingPermission = 'Course Import';
      }
    }

    const checking = sourceChecking || destinationChecking || checkingPermission;
    let state: ProviderDataFlowRouteState = 'available';

    if (enabled) {
      if (needsConnection || missingPermission) state = 'attention';
      else state = checking ? 'checking' : 'active';
    }

    cell.routes.push({
      id: `${kind}-${id}`,
      kind,
      state,
      missingPermission,
      sourceSection,
      tool: kind === 'route'
        ? 'routes'
        : sourceSection === 'suunto'
          ? 'activity-sync'
          : 'auto-sync',
      title: `${kind === 'activity' ? 'Send activities' : 'Send routes'} to ${getProviderDisplayName(destinationServiceName, 'destination')}`,
      activitySyncDestination: kind === 'activity' && destinationSection !== 'garmin' && destinationSection !== 'googleHealth'
        ? destinationSection
        : undefined,
    });
  };

  for (const route of Object.values(ACTIVITY_SYNC_ROUTES)) {
    if (!isActivitySyncRouteUIDAllowlisted(route.id, options.uid)) {
      continue;
    }

    addRoute(
      route.id,
      'activity',
      route.sourceServiceName,
      route.destinationServiceName,
      options.activityRouteSettings?.[route.id]?.enabled === true,
    );
  }

  for (const route of Object.values(ROUTE_DELIVERY_SYNC_ROUTES)) {
    if (!isRouteDeliverySyncRouteUIDAllowlisted(route.id, options.uid)) {
      continue;
    }

    addRoute(
      route.id,
      'route',
      route.sourceServiceName,
      route.destinationServiceName,
      options.routeDeliverySettings?.[route.id]?.enabled === true,
    );
  }

  return {
    connectedServiceCount: matrixRows.filter(row => row.sourceConnected).length,
    checkingServiceCount: matrixRows.filter(row => options.checkingServices?.has(PROVIDER_SECTION_BY_SERVICE[row.sourceServiceName])).length,
    matrixRows,
  };
}

export function buildPublicProviderDataFlowRows(): readonly ProviderDataFlowMatrixRow[] {
  return buildProviderDataFlowSummary({
    uid: 'public-provider-capability-matrix',
    serviceConnectionState: DISCONNECTED_PROVIDER_STATE,
  }).matrixRows;
}
