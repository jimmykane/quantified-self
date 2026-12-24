import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { DataDistance, DataDuration } from '@sports-alliance/sports-lib';
import { Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import type { EventRead } from '@shared/event-read';
import { AppEventService } from '../../services/app.event.service';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppEventColorService } from '../../services/color/app.event.color.service';
import { FirstWorkoutComponent, latestRecordings } from './first-workout.component';

function recording(id: string, day: number, fields: Partial<EventRead> = {}): EventRead {
  // SAFETY: The fixture implements every EventRead member accessed by filtering and the shared row.
  return {
    name: id, getID: () => id, startDate: new Date(2026, 9, day, 9, 15), originalFiles: [{ path: 'example' }],
    getActivityTypesAsString: () => 'Running',
    getStat: vi.fn((type: string) => type === DataDuration.type ? new DataDuration(1800)
      : type === DataDistance.type && day > 1 ? new DataDistance(5600) : undefined),
    ...fields,
  } as EventRead;
}

describe('first recorded activity', () => {
  it('keeps three distinct newest recordings and ignores samples, merges and comparisons', () => {
    const rows = latestRecordings([recording('late import', 1), recording('new', 4), recording('second', 3),
      recording('merged', 8, { isMerge: true }), recording('tool', 9, { toolSource: 'compare' }),
      recording('third', 2), recording('new', 4), recording('benchmark', 6, { hasBenchmark: true }),
      recording('sample', 9, { originalFiles: [] })]);

    expect(rows.map(event => event.getID())).toEqual(['new', 'second', 'third']);
    expect(rows[0].getStat).not.toHaveBeenCalled();
  });

  it('updates the shared rows live, retries read failures and isolates owners', async () => {
    const first = new Subject<EventRead[]>(), retry = new Subject<EventRead[]>(), other = new Subject<EventRead[]>();
    const getEventSummariesBy = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(retry).mockReturnValueOnce(other);
    const logAnalyzeSetup = vi.fn(() => true);
    TestBed.configureTestingModule({ imports: [FirstWorkoutComponent], providers: [
      provideRouter([]), { provide: AppEventService, useValue: { getEventSummariesBy } },
      { provide: AppAnalyticsService, useValue: { logAnalyzeSetup } },
      { provide: AppHapticsService, useValue: { selection: vi.fn() } },
      { provide: AppEventColorService, useValue: { getColorForActivityTypeByActivityTypeGroup: () => null } },
    ] });
    const fixture = TestBed.createComponent(FirstWorkoutComponent);
    const root: HTMLElement = fixture.nativeElement;
    fixture.componentRef.setInput('user', { uid: 'owner' });
    fixture.detectChanges();
    await fixture.whenStable();
    first.next([]);
    fixture.detectChanges();
    expect(root.textContent).toContain('Waiting for your first activity');
    expect(root.textContent).toContain('Explore a sample workout');
    expect(logAnalyzeSetup).not.toHaveBeenCalled();
    fixture.componentRef.setInput('importNotice', 'Check Activity Sync in Garmin Connect.');
    fixture.detectChanges();
    expect(root.textContent).toContain('Check Activity Sync');
    expect(root.textContent).not.toContain('Waiting for your first activity');
    fixture.componentRef.setInput('importNotice', null);
    first.error(new Error('unavailable'));
    fixture.detectChanges();
    root.querySelector('button').click();
    fixture.detectChanges();
    await fixture.whenStable();
    retry.next([recording('newest', 5)]);
    retry.next([recording('older', 1), recording('newest', 5)]);
    fixture.detectChanges();
    const rows = root.querySelectorAll('app-calendar-activity-row a');
    expect(rows).toHaveLength(2);
    expect(rows[0].getAttribute('href')).toBe('/user/owner/event/newest');
    expect(rows[0].textContent.toLowerCase()).toContain('2026');
    expect(rows[0].textContent.toLowerCase()).toContain('km');
    expect(rows[1].textContent.toLowerCase()).not.toContain('km');
    expect(root.querySelector('a[href="/dashboard?focus=readiness"]')?.textContent).toContain('Explore my training and recovery');
    expect(logAnalyzeSetup).toHaveBeenCalledExactlyOnceWith('owner', 'first_workout_available');
    fixture.componentRef.setInput('user', { uid: 'other' });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(root.textContent).not.toContain('newest');
    expect(retry.observed).toBe(false);
    fixture.destroy();
    expect(other.observed).toBe(false);
  });
});
