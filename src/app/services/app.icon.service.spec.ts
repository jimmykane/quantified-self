import { TestBed } from '@angular/core/testing';
import { AppIconService } from './app.icon.service';
import { MatIconRegistry } from '@angular/material/icon';
import { DomSanitizer } from '@angular/platform-browser';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

describe('AppIconService', () => {
    let service: AppIconService;
    let matIconRegistrySpy: { addSvgIcon: any };
    let domSanitizerSpy: { bypassSecurityTrustResourceUrl: any };

    beforeEach(() => {
        matIconRegistrySpy = { addSvgIcon: vi.fn() };
        domSanitizerSpy = { bypassSecurityTrustResourceUrl: vi.fn() };

        TestBed.configureTestingModule({
            providers: [
                AppIconService,
                { provide: MatIconRegistry, useValue: matIconRegistrySpy },
                { provide: DomSanitizer, useValue: domSanitizerSpy }
            ]
        });
        service = TestBed.inject(AppIconService);
    });

    it('should be created', () => {
        expect(service).toBeTruthy();
    });

    it('should register icons', () => {
        service.registerIcons();
        // Check that addSvgIcon was called multiple times (at least once for each icon in the list)
        expect(matIconRegistrySpy.addSvgIcon).toHaveBeenCalled();
        // We can be more specific if we want, checking for a specific icon
        expect(matIconRegistrySpy.addSvgIcon).toHaveBeenCalledWith('logo', undefined);
        expect(matIconRegistrySpy.addSvgIcon).toHaveBeenCalledWith('wahoo', undefined);
        expect(matIconRegistrySpy.addSvgIcon).toHaveBeenCalledWith('google-health', undefined);
        expect(domSanitizerSpy.bypassSecurityTrustResourceUrl).toHaveBeenCalledWith('assets/logos/google-health.svg');
        expect(domSanitizerSpy.bypassSecurityTrustResourceUrl).not.toHaveBeenCalledWith('assets/logos/facebook_logo.svg');
    });

    it('embeds the official Google Health PNG unchanged in the SVG registry asset', () => {
        const icon = readFileSync(resolve(process.cwd(), 'src/assets/logos/google-health.svg'), 'utf8');
        const document = new DOMParser().parseFromString(icon, 'image/svg+xml');
        const embeddedImage = document.querySelector('image');
        const source = embeddedImage?.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ?? '';
        expect(document.documentElement.getAttribute('viewBox')).toBe('0 0 256 256');
        expect(source).toMatch(/^data:image\/png;base64,/);
        const png = Buffer.from(source.split(',')[1], 'base64');
        expect(createHash('sha256').update(png).digest('hex')).toBe('cd52b3eef859f864d3c910232deec78fd81ecdd679a3873fdd1e052fb621697a');
    });

    it('keeps the Wahoo registry asset as a path-based SVG', () => {
        const wahooIcon = readFileSync(resolve(process.cwd(), 'src/assets/logos/wahoo.svg'), 'utf8');

        expect(wahooIcon).toContain('<path ');
        expect(wahooIcon).toContain('fill="currentColor"');
        expect(wahooIcon).not.toContain('fill="black"');
        expect(wahooIcon).not.toContain('<image');
        expect(wahooIcon).not.toContain('data:image');
    });
});
