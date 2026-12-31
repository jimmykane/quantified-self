import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatChipsModule } from '@angular/material/chips';
import { RouterLink } from '@angular/router';
import { AppChartSharedModule } from '../../../modules/app-chart-shared.module';
import type { ServiceNames } from '@sports-alliance/sports-lib';
import { getProviderDisplayName } from '@shared/provider-presentation';
import type { HistoryImportProgressItem } from '../../../helpers/history-import-progress.helper';
import { PageHeaderComponent } from '../../shared/page-header/page-header.component';
import { ServiceSourceIconComponent } from '../../event-summary/service-source-icon/service-source-icon.component';
import {
  PROVIDER_SECTION_BY_SERVICE,
  type ProviderDataFlowMatrixRoute, type ProviderDataFlowSummary, type ProviderServiceSectionId,
} from '../../shared/provider-data-flow-matrix/provider-data-flow-matrix.helper';

export type ServiceSectionId = ProviderServiceSectionId | 'mcp';

export interface ServiceSectionOption {
  id: ServiceSectionId;
  label: string;
  providerId: ProviderServiceSectionId | null;
  serviceName: ServiceNames | null;
  requiresPro: boolean;
  href: string;
}

export interface DirectoryStatus {
  state: 'checking' | 'connected' | 'disconnected' | 'reconnect' | 'pending' | 'review' | 'unavailable';
  account?: string;
  activityExportGranted?: boolean;
}

const states = {
  checking: 'Checking…', connected: 'Connected', disconnected: 'Not connected',
  reconnect: 'Reconnect required', pending: 'Disconnect pending', review: 'Review required', unavailable: 'Status unavailable',
};

function providerAction(state: DirectoryStatus['state'], pro: boolean): string {
  if (state === 'reconnect') return 'Reconnect';

  if (state === 'disconnected') return pro ? 'Connect' : 'Explore Pro';

  if (state === 'review' || state === 'unavailable') return 'Review';

  return 'Manage';
}

function syncPaths(flow: ProviderDataFlowSummary, section: ProviderServiceSectionId) {
  return flow.matrixRows.flatMap(row => row.cells.flatMap(cell => {
    const incoming = PROVIDER_SECTION_BY_SERVICE[cell.destinationServiceName] === section;

    return cell.routes.filter(route => route.state !== 'available' && (incoming || route.sourceSection === section))
      .map(route => ({
        route,
        direction: (route.kind === 'activity' ? 'Activities' : 'Routes') + (incoming ? ' from' : ' to'),
        partner: getProviderDisplayName(incoming ? row.sourceServiceName : cell.destinationServiceName, 'source'),
      }));
  }));
}

const disconnectedHints: Record<ProviderServiceSectionId, string> = {
  garmin: 'Import activities, sleep and available Health data.',
  suunto: 'Import activities, sleep, Health data and routes.',
  coros: 'Import activities, sleep and daily Health data.',
  wahoo: 'Import eligible Wahoo workouts.',
  googleHealth: 'Manage Google Health access.',
};

function importStep(item?: HistoryImportProgressItem) {
  if (item?.kind !== 'active' && item?.kind !== 'retrying') return null;
  const index = item.steps.findIndex(step => ['queued', 'requesting', 'retrying'].includes(step.status));

  return index < 0 ? null : `Step ${index + 1} of ${item.steps.length} · ${item.steps[index].label}`;
}

@Component({
  selector: 'app-connections-directory',
  imports: [DatePipe, MatButtonModule, MatIconModule, MatChipsModule, PageHeaderComponent, ServiceSourceIconComponent, RouterLink, AppChartSharedModule],
  templateUrl: './connections-directory.component.html',
  styleUrl: './connections-directory.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConnectionsDirectoryComponent {
  readonly sections = input.required<readonly ServiceSectionOption[]>();
  readonly statuses = input.required<Partial<Record<ProviderServiceSectionId, DirectoryStatus>>>();
  readonly imports = input.required<readonly HistoryImportProgressItem[]>();
  readonly flow = input.required<ProviderDataFlowSummary>();
  readonly pro = input.required<boolean>();
  readonly selectSection = output<{event: MouseEvent; section: ServiceSectionId}>();
  readonly history = output<ProviderServiceSectionId>();
  readonly sync = output<ProviderDataFlowMatrixRoute>();
  readonly setupSync = output<ProviderServiceSectionId>();
  readonly mcp = computed(() => this.sections().find(option => option.id === 'mcp'));
  readonly rows = computed(() => this.sections().flatMap(option => {
    const section = option.providerId;

    if (!section || !option.serviceName) return [];
    const { state, account } = this.statuses()[section] ?? { state: 'checking' };
    const connected = state === 'connected';
    const latest = this.pro() ? this.imports().find(entry => entry.serviceName === option.serviceName) : undefined;

    const verifyingCoros = section === 'coros' && (state === 'checking' || state === 'unavailable');

    const retainedIssue = (state === 'reconnect' || verifyingCoros) && latest?.kind === 'attention'
      && latest.steps.some(step => step.status === 'failed' || (step.status === 'skipped' && step.message));

    const item = connected || retainedIssue ? latest : undefined;
    const historyIssue = item?.kind === 'attention' || item?.kind === 'unavailable';
    const attention = historyIssue || state === 'reconnect' || state === 'review' || state === 'unavailable';
    const paths = syncPaths(this.flow(), section);

    return [{
      section, option, state, account, connected, item, attention, historyIssue, paths,
      status: states[state], action: section === 'googleHealth' ? 'Manage' : providerAction(state, this.pro()), step: importStep(item),
      hint: state === 'disconnected' ? disconnectedHints[section] : '',
      hasTools: section !== 'googleHealth',
    }];
  }));
  readonly connected = computed(() => this.rows().filter(row => row.connected).length);
  readonly checking = computed(() => this.rows().some(row => row.state === 'checking'));
  readonly issues = computed(() => this.rows().filter(row => row.attention));
}
