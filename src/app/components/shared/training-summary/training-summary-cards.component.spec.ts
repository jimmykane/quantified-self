import { ComponentFixture, TestBed } from '@angular/core/testing';
import { describe, expect, it, beforeEach } from 'vitest';
import { TrainingSummaryCardsComponent } from './training-summary-cards.component';
import { requireTestElement } from '../../../test-support/dom-elements';

describe('TrainingSummaryCardsComponent', () => {
  let fixture: ComponentFixture<TrainingSummaryCardsComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [TrainingSummaryCardsComponent] }).compileComponents();
    fixture = TestBed.createComponent(TrainingSummaryCardsComponent);
  });

  it('uses the owner’s load labels and leaves missing weeks blank when switching the preview range', () => {
    const page = fixture.componentInstance;
    const week = 7 * 86400000;
    const points = [0, 1, 4, 6, 7].map(i => ({ time: i * week, value: i, valueText: String(i) }));
    fixture.componentRef.setInput('loadMetrics', [
      { id: 'ctl', valueText: '0', history: { points } },
      { id: 'atl', valueText: '54', history: { points } },
      { id: 'now', valueText: '--' },
    ]);
    expect(page.metrics().map(item => item.value)).toEqual(['0 CTL', '54 ATL']);
    expect(page.history()?.points.map(point => point.value)).toEqual([4, null, 6, 7]);
    page.changeWeeks('8');
    expect(page.history()?.points.map(point => point.value)).toEqual([0, 1, null, null, 4, null, 6, 7]);
    fixture.componentRef.setInput('loadMetrics', [{ id: 'ctl', valueText: '3', history: { points: [points[0]] } }]);
    expect(page.history()).toBeNull();
  });

  it('renders shared state, metric text, and indicators in workspace mode', () => {
    fixture.componentRef.setInput('cards', [
      {
        id: 'state',
        label: 'State',
        valueText: 'Balanced',
        captionText: 'TSS-only load model',
        kind: 'state',
      },
      {
        id: 'training-time',
        label: 'Training time',
        valueText: '18h 42m',
        captionText: '+12% versus usual',
        indicator: {
          label: 'Training time versus usual',
          value: 12,
          variant: 'deviation',
        },
      },
    ]);
    fixture.detectChanges();

    const element = requireTestElement(fixture.nativeElement, HTMLElement);
    const summaryGroup = element.querySelector('.training-summary-grid');
    expect(summaryGroup?.getAttribute('role')).toBe('group');
    expect(summaryGroup?.getAttribute('aria-label')).toBe('Current Training overview');
    expect(element.querySelector('.training-state-panel')).toBeTruthy();
    expect(element.querySelectorAll('.training-summary-rows article')).toHaveLength(2);
    expect(element.querySelector('.qs-glass-card-panel')).toBeNull();
    expect(element.querySelectorAll('app-metric-indicator')).toHaveLength(1);
    expect(element.querySelector('.training-metric-token')?.textContent).toContain('18h');
    expect(element.textContent).toContain('TSS-only load model');
  });

  it('uses the compact preview presentation and preserves status semantics', () => {
    fixture.componentRef.setInput('mode', 'preview');
    fixture.componentRef.setInput('cards', [{
      id: 'preparing',
      label: 'Training comparison',
      valueText: 'Preparing',
      captionText: 'Reading recent workouts.',
      span: 'double',
      announcesStatus: true,
    }]);
    fixture.detectChanges();

    const element = requireTestElement(fixture.nativeElement, HTMLElement);
    expect(element.querySelector('.training-summary-grid--preview')).toBeTruthy();
    expect(element.querySelector('.qs-glass-card-panel')).toBeNull();
    expect(element.querySelector('article')?.getAttribute('role')).toBe('status');
  });

  it('can neutralize the state caption without changing metrics or the input model', () => {
    const cards = [{ id: 'state', kind: 'state', label: 'State', valueText: 'Fresh', captionText: 'Ready to train' },
      { id: 'time', label: 'Training time', valueText: '12h', captionText: '18% less than usual' }];

    fixture.componentRef.setInput('cards', cards);
    fixture.componentRef.setInput('stateCaptionOverride', 'Low training load'); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Fresh');
    expect(fixture.nativeElement.textContent).toContain('Low training load');
    expect(fixture.nativeElement.textContent).toContain('18% less than usual');
    expect(cards[0].captionText).toBe('Ready to train');
    fixture.componentRef.setInput('stateCaptionOverride', null); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Ready to train');
  });
});
