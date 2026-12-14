import { Component, signal, type WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { HasRoleDirective } from './has-role.directive';
import { AppUserService } from '../services/app.user.service';
import { vi, describe, it, expect, beforeEach } from 'vitest';

import { LoggerService } from '../services/logger.service';
import { Firestore } from 'app/firebase/firestore';

@Component({
    standalone: true,
    template: `
    <div class="pro-content" *appHasRole="'pro'">Pro Content</div>
  `,
    imports: [HasRoleDirective]
})
class HasRoleTestComponent { }

describe('HasRoleDirective', () => {
    let fixture: ComponentFixture<HasRoleTestComponent>;
    let userServiceStub: { isProSignal: WritableSignal<boolean> };

    beforeEach(async () => {
        userServiceStub = {
            isProSignal: signal(false)
        };

        await TestBed.configureTestingModule({
            imports: [HasRoleTestComponent, HasRoleDirective],
            providers: [
                { provide: AppUserService, useValue: userServiceStub },
                { provide: LoggerService, useValue: { error: vi.fn() } },
                { provide: Firestore, useValue: {} }
            ]
        }).compileComponents();
    });

    beforeEach(() => {
        fixture = TestBed.createComponent(HasRoleTestComponent);
    });

    it('shows content for a Pro user', () => {
        userServiceStub.isProSignal.set(true);
        fixture.detectChanges();

        expect(fixture.debugElement.query(By.css('.pro-content'))).toBeTruthy();
    });

    it('hides Pro content for a Starter user', () => {
        fixture.detectChanges();

        expect(fixture.debugElement.query(By.css('.pro-content'))).toBeNull();
    });

    it('removes Pro content when access ends', () => {
        userServiceStub.isProSignal.set(true);
        fixture.detectChanges();
        expect(fixture.debugElement.query(By.css('.pro-content'))).toBeTruthy();

        userServiceStub.isProSignal.set(false);
        fixture.detectChanges();

        expect(fixture.debugElement.query(By.css('.pro-content'))).toBeNull();
    });
});
