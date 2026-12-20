import { mount } from 'svelte';
import './app.css';
import App from './App.svelte';
import PlayerHud from './lib/PlayerHud.svelte';

const isHudWindow =
  typeof window !== 'undefined' &&
  (Boolean(window.__KINO_HUD__) ||
    window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label === 'hud' ||
    new URLSearchParams(window.location.search).get('hud') === '1');

if (isHudWindow) {
  document.documentElement.classList.add('hud-transparent');
  document.body.classList.add('hud-transparent');
}

const app = mount(isHudWindow ? PlayerHud : App, {
  target: document.getElementById('app')
});

export default app;
