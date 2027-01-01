import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { WorkoutTimeInputComponent } from './workout-time-input.component';

@Component({ standalone: true, imports: [WorkoutTimeInputComponent], template: `
  <app-workout-time-input [value]="value()" [mode]="mode()" [label]="label()" [disabled]="disabled()"
    [summaryPrefix]="summaryPrefix()" [previousRestSeconds]="previousRestSeconds()" [nextStepLabel]="nextStepLabel()"
    (valueChange)="value.set($event)"></app-workout-time-input>` })
class Host {
  readonly value = signal<number | null>(1.25);
  readonly mode = signal<'duration' | 'pace'>('duration');
  readonly label = signal('Duration');
  readonly disabled = signal(false);
  readonly summaryPrefix = signal<string | null>(null);
  readonly previousRestSeconds = signal<number | null>(null);
  readonly nextStepLabel = signal<string | null>(null);
}

describe('WorkoutTimeInputComponent', () => {
  async function render() {
    await TestBed.configureTestingModule({ imports: [Host] }).compileComponents();
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();

    return fixture;
  }

  it('hydrates legacy decimal minutes silently and emits explicit hours/minutes/seconds', async () => {
    const fixture = await render();
    const child = fixture.debugElement.query(By.directive(WorkoutTimeInputComponent)).componentInstance as WorkoutTimeInputComponent;
    const emit = vi.spyOn(child.valueChange, 'emit');
    expect(child.parts()).toEqual({ hours: 0, minutes: 1, seconds: 15 });
    expect(emit).not.toHaveBeenCalled();
    child.changePart('hours', 1); child.changePart('minutes', 2); child.changePart('seconds', 3);
    fixture.detectChanges(); await fixture.whenStable();
    expect(fixture.componentInstance.value()).toBe(62.05);
    expect(child.parts()).toEqual({ hours: 1, minutes: 2, seconds: 3 });
    expect(fixture.nativeElement.querySelector('[data-duration-part="seconds"]').getAttribute('aria-label')).toBe('Duration seconds');
  });

  it('shows explicit seconds, then a non-blocking minutes warning through real inputs', async () => {
    const fixture = await render();
    fixture.componentInstance.value.set(0.25);
    fixture.componentInstance.summaryPrefix.set('Rest for');
    fixture.componentInstance.previousRestSeconds.set(15);
    fixture.componentInstance.nextStepLabel.set('Next: Work · 50 m');
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.duration-summary').textContent).toContain('Rest for 15 seconds');
    expect(fixture.nativeElement.querySelector('.duration-summary').textContent).toContain('Next: Work · 50 m');

    for (const [part, value] of [['minutes', '15'], ['seconds', '0']]) {
      const input: HTMLInputElement = fixture.nativeElement.querySelector(`[data-duration-part="${part}"]`);
      input.value = value; input.dispatchEvent(new Event('input', { bubbles: true }));
      fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    }

    expect(fixture.componentInstance.value()).toBe(15);
    expect(fixture.nativeElement.querySelector('.duration-summary').textContent).toContain('Rest for 15 minutes');
    expect(fixture.nativeElement.querySelector('.duration-warning').textContent).toContain('previous rest is 15 seconds');
    expect(fixture.nativeElement.querySelector('[role="alert"]')).toBeNull();
    fixture.componentInstance.previousRestSeconds.set(600);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.duration-warning')).toBeNull();
    fixture.componentInstance.value.set(NaN);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.duration-summary').textContent).toContain('Set a duration');
    expect(fixture.nativeElement.querySelector('.duration-warning')).toBeNull();
    fixture.componentInstance.mode.set('pace');
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.duration-summary')).toBeNull();
  });

  it('keeps cleared/invalid typing on the parent echo instead of resetting it to zero', async () => {
    const fixture = await render();
    const child = fixture.debugElement.query(By.directive(WorkoutTimeInputComponent)).componentInstance as WorkoutTimeInputComponent;
    child.changePart('minutes', null);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(child.parts().minutes).toBeNull();
    expect(fixture.componentInstance.value()).toBeNaN();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('positive duration');
    expect(fixture.nativeElement.querySelector('[data-duration-part="minutes"]').getAttribute('aria-describedby'))
      .toContain(child.errorId);
    child.changePart('minutes', 1); child.changePart('seconds', 30);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.componentInstance.value()).toBe(1.5);
    expect(child.error()).toBeNull();
  });

  it('emits the exact authored seconds alongside the legacy minute boundary', async () => {
    const fixture = await render();
    const child = fixture.debugElement.query(By.directive(WorkoutTimeInputComponent)).componentInstance as WorkoutTimeInputComponent;
    const emit = vi.spyOn(child.durationChange, 'emit');
    child.changePart('minutes', 0); child.changePart('seconds', 31);
    expect(emit).toHaveBeenLastCalledWith({ minutes: 31 / 60, seconds: 31 });
    child.changePart('seconds', null);
    expect(emit).toHaveBeenLastCalledWith({ minutes: NaN, seconds: NaN });
    fixture.componentInstance.disabled.set(true);
    fixture.detectChanges(); await fixture.whenStable();
    emit.mockClear(); child.changePart('seconds', 31);
    expect(emit).not.toHaveBeenCalled();
  });

  it('keeps no-op typing silent so displayed precision cannot overwrite the original value', async () => {
    const fixture = await render();
    fixture.componentInstance.value.set(123.456789012345 / 60);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const child = fixture.debugElement.query(By.directive(WorkoutTimeInputComponent)).componentInstance as WorkoutTimeInputComponent;
    const emitValue = vi.spyOn(child.valueChange, 'emit');
    const emitDuration = vi.spyOn(child.durationChange, 'emit');
    child.changePart('hours', child.parts().hours);
    child.changePart('seconds', child.parts().seconds);
    expect(emitValue).not.toHaveBeenCalled(); expect(emitDuration).not.toHaveBeenCalled();
    fixture.componentInstance.mode.set('pace');
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    child.changePace(child.paceText());
    expect(emitValue).not.toHaveBeenCalled();
    expect(fixture.componentInstance.value()).toBe(123.456789012345 / 60);
  });

  it('accepts colon pace entry, retains partial typing and refreshes on external changes', async () => {
    const fixture = await render();
    fixture.componentInstance.mode.set('pace'); fixture.componentInstance.label.set('Faster min/km');
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const child = fixture.debugElement.query(By.directive(WorkoutTimeInputComponent)).componentInstance as WorkoutTimeInputComponent;
    expect(child.paceText()).toBe('1:15');
    child.changePace('4:'); fixture.detectChanges(); await fixture.whenStable();
    expect(child.paceText()).toBe('4:'); expect(fixture.componentInstance.value()).toBeNaN();
    child.changePace('4:30'); fixture.detectChanges(); await fixture.whenStable();
    expect(fixture.componentInstance.value()).toBe(4.5); expect(child.error()).toBeNull();
    fixture.componentInstance.value.set(5); fixture.detectChanges(); await fixture.whenStable();
    expect(child.paceText()).toBe('5:00');
  });

  it('disables all native fields and rejects programmatic edits while pending', async () => {
    const fixture = await render(); fixture.componentInstance.disabled.set(true);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const child = fixture.debugElement.query(By.directive(WorkoutTimeInputComponent)).componentInstance as WorkoutTimeInputComponent;
    expect([...fixture.nativeElement.querySelectorAll('input')].every((input: HTMLInputElement) => input.disabled)).toBe(true);
    child.changePart('seconds', 30); child.changePace('4:30');
    expect(fixture.componentInstance.value()).toBe(1.25);
  });
});
