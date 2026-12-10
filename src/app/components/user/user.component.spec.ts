import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { EMPTY, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ActivatedRoute, Router } from '@angular/router';
import { MatSnackBar } from '@angular/material/snack-bar';

import { UserComponent } from './user.component';
import { AppAuthService } from '../../authentication/app.auth.service';
import { AppUserService } from '../../services/app.user.service';
import { LoggerService } from '../../services/logger.service';

describe('UserComponent', () => {
  let fixture: ComponentFixture<UserComponent>;
  let mockRouter: { navigate: ReturnType<typeof vi.fn>; events: typeof EMPTY; currentNavigation: () => null; url: string };
  let mockSnackBar: { open: ReturnType<typeof vi.fn> };
  let mockLogger: { error: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    mockRouter = {
      navigate: vi.fn().mockResolvedValue(true),
      events: EMPTY,
      currentNavigation: () => null,
      url: '/settings',
    };
    mockSnackBar = {
      open: vi.fn(),
    };
    mockLogger = { error: vi.fn() };

    await TestBed.configureTestingModule({
      declarations: [UserComponent],
      providers: [
        { provide: AppAuthService, useValue: { user$: of(null), authState$: of(null) } },
        { provide: ActivatedRoute, useValue: { snapshot: { data: {} } } },
        { provide: AppUserService, useValue: { profileReadState$: of({ status: 'signed-out' }) } },
        { provide: Router, useValue: mockRouter },
        { provide: MatSnackBar, useValue: mockSnackBar },
        { provide: LoggerService, useValue: mockLogger },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

  });

  it('shows the signed-out message even when login navigation rejects', async () => {
    const error = new Error('navigation failed');
    mockRouter.navigate.mockRejectedValueOnce(error);
    fixture = TestBed.createComponent(UserComponent);

    fixture.detectChanges();
    await fixture.whenStable();

    expect(mockSnackBar.open).toHaveBeenCalledWith('You were signed out.');
    expect(mockLogger.error).toHaveBeenCalledWith('[PrivatePageSession] Login navigation failed', error);
  });
});
