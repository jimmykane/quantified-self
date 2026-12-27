import { Component, inject, signal } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideAnimations } from '@angular/platform-browser/animations';
import { MAT_ICON_DEFAULT_OPTIONS } from '@angular/material/icon';
import { ActivityTypes, AppThemes, EventImporterJSON, FileType, type User } from '@sports-alliance/sports-lib';
import { of } from 'rxjs';
import { MaterialModule } from '../../modules/material.module';
import { BenchmarkModule } from '../../modules/benchmark.module';
import { AppBenchmarkFlowService } from '../../services/app.benchmark-flow.service';
import { BenchmarkAnalysisService } from '../../services/benchmark-analysis.service';
import { AssistantQuotaService } from '../../services/assistant-quota.service';
import { AppEventColorService } from '../../services/color/app.event.color.service';
import { AppDeviceColorPreferenceService } from '../../services/color/app-device-color-preference.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppThemeService } from '../../services/app.theme.service';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { AppAuthService } from '../../authentication/app.auth.service';
import { AppEventService } from '../../services/app.event.service';
import { AppActivityCursorService } from '../../services/activity-cursor/app-activity-cursor.service';
import { AppUserSettingsQueryService } from '../../services/app.user-settings-query.service';
import { LoggerService } from '../../services/logger.service';
import { Clipboard } from '@angular/cdk/clipboard';
import { getDefaultUserUnitSettings } from '@shared/unit-aware-display';
import { analyzeBenchmarkGroup } from '@shared/benchmark-group-evidence';
import { benchmarkInterpretationSchema, type BenchmarkAnalysisRequest } from '@shared/benchmark-analysis';
import type { AppEventInterface } from '@shared/app-event.interface';

const startMs = 1_800_000_000_000;
const duration = 360;
const names = ['Device Alpha', 'Device Bravo', 'Device Charlie', 'Device Delta'];
const colors = ['#2979b8', '#27805f', '#cb7937', '#8e62aa'];

const recordings = names.map((_, device) => {
  const indices = Array.from({ length: duration + 1 }, (_, i) => i);

  return { startMs, endMs: startMs + duration * 1000, indexAt: (time: number) => Math.round((time - startMs) / 1000),
    streams: { 'Heart Rate': indices.map(i => 140 + 10 * Math.sin(i / 17) + device * 0.4),
      Power: indices.map(i => 220 + 30 * Math.sin(i / 17) + device * 2),
      Altitude: indices.map(i => 100 + 10 * Math.sin(i / 17) + device),
      Latitude: indices.map(i => 45 + i * 0.00001 + (device === 2 && i >= 240 && i < 300 ? 0.004 : 0)),
      Longitude: indices.map(i => 15 + i * 0.00001 + device * 0.000003) },
    totals: { Distance: 1080 + device * 10 }, quality: [] };
});
// SAFETY: Sports Lib imports the synthetic JSON into complete event and activity models.

const event: AppEventInterface = EventImporterJSON.getEventFromJSON({
  name: 'Synthetic four-device run', startDate: startMs, endDate: startMs + duration * 1000, srcFileType: FileType.FIT,
  description: null, isMerge: true, stats: {}, activities: names.map(name => ({ name, startDate: startMs,
    endDate: startMs + duration * 1000, type: ActivityTypes.Running, creator: { name, devices: [] }, stats: {}, laps: [], events: [], intensityZones: [], streams: [] })),
} as Parameters<typeof EventImporterJSON.getEventFromJSON>[0]).setID('synthetic-comparison');

event.mergeType = 'benchmark';

event.getActivities().forEach((activity, i) => activity.setID(`device-${i + 1}`));
// SAFETY: this fixture supplies the UID and unit settings consumed by the benchmark flow only.

const user = { uid: 'synthetic-owner', settings: { unitSettings: getDefaultUserUnitSettings() } } as User;
let generated = 0;

const service = {
  ownerChanges: () => of(true), isOwner: () => true,
  load: async () => ({ result: null, stale: false, pending: false }),
  prepare: async (_user: User, input: Omit<BenchmarkAnalysisRequest, 'sourceRevision' | 'evidence'>) => {
    const selected = input.activityIds.map(id => recordings[Number(id.split('-')[1]) - 1]);

    return { request: { ...input, sourceRevision: 0, evidence: analyzeBenchmarkGroup(selected, input.reference, input.autoAlignTime) }, recordings: selected };
  },
  generate: async (_user: User, request: BenchmarkAnalysisRequest) => {
    generated++;
    document.body.dataset['generations'] = String(generated);
    const window = request.evidence.findings.find(item => item.type === 'GNSS separation' && item.fact === 'window');
    const ordered = window ? [window, ...request.evidence.findings.filter(item => item !== window)] : request.evidence.findings;

    return { version: 1, requestId: request.requestId, signature: 'a'.repeat(64), sourceRevision: 0, eventCreatedAt: startMs,
      activityIds: request.activityIds, reference: request.reference, autoAlignTime: request.autoAlignTime, language: request.language,
      generatedAtMs: startMs, evidence: request.evidence, interpretation: benchmarkInterpretationSchema.parse({
        summary: 'Three recordings stay close while D3 diverges during a sustained interval. Compare sensor agreement and the recorded distance totals.',
        metrics: request.evidence.metrics.map(metric => ({ type: metric.type, evidenceIds: [request.evidence.findings.find(item => item.type === metric.type)!.id], interpretation: 'Compare the recorded values and available evidence.' })),
        findings: ordered.map(item => ({ id: item.id, interpretation: 'Inspect the measured differences and relevant coverage.' })),
      }) };
  },
};

@Component({ selector: 'app-benchmark-browser', standalone: true, imports: [MaterialModule, BenchmarkModule],
  template: '<button mat-flat-button (click)="open()">Open benchmark</button>' })
class BenchmarkBrowserComponent {
  private flow = inject(AppBenchmarkFlowService);
  open(): void { void this.flow.openBenchmarkSelectionDialog({ event, user, comparisonOwnerUid: user.uid }); }
}

bootstrapApplication(BenchmarkBrowserComponent, { providers: [provideAnimations(),
  { provide: MAT_ICON_DEFAULT_OPTIONS, useValue: { fontSet: 'material-symbols-rounded' } },
  { provide: AppAuthService, useValue: { user$: of(user) } },
  { provide: AppEventService, useValue: {} },
  { provide: AppAnalyticsService, useValue: { logEvent() {} } },
  { provide: AppActivityCursorService, useValue: { setCursor() {} } },
  { provide: AppUserSettingsQueryService, useValue: { unitSettings: signal(getDefaultUserUnitSettings()), chartSettings: signal({}) } },
  { provide: AppDeviceColorPreferenceService, useValue: { deviceColorByName: signal({}) } },
  { provide: AppEventColorService, useValue: { getActivityColor: (_activities: unknown[], activity: { getID(): string }) => colors[Number(activity.getID().split('-')[1]) - 1] } },
  { provide: BenchmarkAnalysisService, useValue: service },
  { provide: AssistantQuotaService, useValue: { loadQuotaStatus: async () => ({ remainingCount: 20 - generated }) } },
  { provide: AppThemeService, useValue: { appTheme: signal(AppThemes.Normal) } },
  { provide: AppHapticsService, useValue: { selection() {}, success() {}, error() {} } },

  { provide: Clipboard, useValue: { copy: (text: string) => {
    document.body.dataset['copied'] = text;

    return true;
  } } },
  { provide: LoggerService, useValue: console },
] }).catch(error => console.error(error));
