import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppWindowService } from '../../services/app.window.service';
import { AndroidAppCheckErrorComponent } from './android-app-check-error.component';

describe('Android startup recovery', () => {
  afterEach(() => vi.useRealTimers());

  function render() {
    const reload = vi.fn();
    const selection = vi.fn();
    TestBed.configureTestingModule({ providers: [
      { provide: AppWindowService, useValue: { windowRef: { location: { reload } } } },
      { provide: AppHapticsService, useValue: { selection } },
    ] });
    const fixture = TestBed.createComponent(AndroidAppCheckErrorComponent);
    fixture.detectChanges();
    const button: HTMLButtonElement = fixture.nativeElement.querySelector('button');
    return { fixture, button, reload, selection };
  }

  it('waits for an explicit Retry and suppresses duplicate requests while navigation starts', () => {
    vi.useFakeTimers();
    const { fixture, button, reload, selection } = render();
    expect(fixture.nativeElement.querySelector('main').getAttribute('aria-labelledby')).toBe('device-check-title');
    const brand = fixture.nativeElement.querySelector('.qs-app-boot-brand');
    expect(brand.textContent.trim()).toBe('Quantified Self');
    expect(fixture.nativeElement.querySelector('h1').textContent.trim()).toBe('Couldn’t verify this device');
    expect(button.textContent?.trim()).toBe('Retry');
    expect(reload).not.toHaveBeenCalled();
    expect(selection).not.toHaveBeenCalled();

    button.click();
    fixture.detectChanges();
    button.click();
    expect(reload).toHaveBeenCalledOnce();
    expect(selection).toHaveBeenCalledOnce();
    expect(button.disabled).toBe(true);
    expect(button.textContent?.trim()).toBe('Retrying…');
    expect(fixture.nativeElement.querySelector('.qs-app-boot-brand')).toBe(brand);
    expect(fixture.nativeElement.querySelector('[role="status"]').textContent).toContain('Verifying this device…');

    vi.advanceTimersByTime(5_000);
    fixture.detectChanges();
    expect(button.disabled).toBe(false);
    expect(reload).toHaveBeenCalledOnce();
    fixture.destroy();
  });

  it('allows another Retry if navigation fails', () => {
    vi.useFakeTimers();
    const { fixture, button, reload, selection } = render();
    reload.mockImplementationOnce(() => { throw new Error('Navigation failed'); });
    selection.mockImplementationOnce(() => { throw new Error('Haptics unavailable'); });
    button.click();
    fixture.detectChanges();
    expect(reload).toHaveBeenCalledOnce();
    expect(button.disabled).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
