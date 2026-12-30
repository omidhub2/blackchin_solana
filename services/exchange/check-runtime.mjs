import {createExchangeChildren} from './children.mjs';
import {createWalwelAuth} from '../../apps/walwel/server/auth.mjs';
import {createWalwelApp} from '../../apps/walwel/server/app.mjs';
import {issueApiCredential} from '../../src/infrastructure/database/tenant.repository.js';
if([createExchangeChildren,createWalwelAuth,createWalwelApp,issueApiCredential].some(fn=>typeof fn!=='function'))throw Error('Exchange runtime dependency missing');
console.log('Exchange account, core credential and existing-HD Child runtime imports verified. No database mutation or core request.');
