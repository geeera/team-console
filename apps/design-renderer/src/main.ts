import { bootstrapApplication } from '@angular/platform-browser';
import { rendererConfig } from './app/app.config';
import { RendererRoot } from './app/renderer-root';

bootstrapApplication(RendererRoot, rendererConfig).catch((error: unknown) => console.error(error));
