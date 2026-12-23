import { mount } from 'svelte';
import { parseMusicXmlFile } from '$lib/musicxml/parser';
import music from '../static/fixtures/demo/Mozart_Lacrymosa_from_Requiem_SATB_with_piano.musicxml?raw';
import '../src/app.css';
import { initTheme } from '$lib/theme';
import App from './App.svelte';

initTheme();

const target = document.getElementById('app')!;
const parsed = parseMusicXmlFile(music);
target.replaceChildren();
mount(App, { target, props: { parsed } });
