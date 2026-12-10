// Genie rebuild 9.3: when a Bays intent-check incident is the engine's own fix (server/src/intentHeal.ts), pure, no database.
const assert = require('node:assert/strict');
const { passFor, targetOf, line, recipientsOf, channelOf, idsOf } = require('../../server-dist/server/src/intentHeal.js');

const miss = { check_id: 'IC-1', tool: 'update_record', at: '2026-11-18T10:49:13.378Z', action: 'Change loop LOOP-1791181087549-GAJV ("Three vFarm hardware items")' };
const same = { check_id: 'IC-2', tool: 'update_record', at: '2026-11-18T10:50:23.000Z', action: 'Change loop LOOP-1791181087549-GAJV ("Three vFarm hardware items")' };
const other = { check_id: 'IC-3', tool: 'update_record', at: '2026-11-18T10:50:00.000Z', action: 'Change loop LOOP-1790000000000-ABCD ("Another")' };
const otherTool = { check_id: 'IC-4', tool: 'close_decision_watch', at: '2026-11-18T10:50:00.000Z', action: 'Close LOOP-1791181087549-GAJV' };
const late = { ...same, check_id: 'IC-5', at: '2026-11-18T11:30:00.000Z' };

assert.equal(targetOf(miss.action), 'LOOP-1791181087549-GAJV');
assert.equal(targetOf('Change Decision Watch DW-1793943283984-BEFG (owner Jason)'), 'DW-1793943283984-BEFG');
assert.equal(targetOf('Open a new loop: "VFARM_CONFIDENCE_SCORING_V0"'), null, 'a new loop names no record');
assert.equal(passFor(miss, [other, otherTool, same]).check_id, 'IC-2', 'the pass on the same record and tool is the fix');
assert.equal(passFor(miss, [other]), null, 'a pass on a different record is not the fix (13 Nov: DQ1P passed, BEFG had missed)');
assert.equal(passFor(miss, [otherTool]), null, 'a different tool is not the fix (16 Nov: close_decision_watch after a missed update_record)');
assert.equal(passFor(miss, [late]), null, 'outside 30 minutes it is left for a person');
assert.equal(passFor({ ...miss, action: 'Open a new loop: "x"', tool: 'create_record' }, [{ ...same, tool: 'create_record', action: 'Open a new loop: "x"' }]), null, 'a write with no record is never closed here (17 Nov: AGENT-117)');
assert.ok(line('INC-BAYS.AGENT-120', 'update_record', 'LOOP-1791181087549-GAJV', 'IC-2', '7029', 70).includes('70 seconds later'));

// 9 Dec 2026, INC-BAYS.AGENT-198 and -199: a send_nudge DM refused twice, the same people nudged on the next ask in the channel.
const dm = (to, cc, text) => `Send a Slack DM as Bays to ${to}${cc ? `, with a marked copy to ${cc}` : ''}. The message says: "${text}".`;
const dmMiss = { check_id: 'IC-10', tool: 'send_nudge', at: '2026-12-09T17:23:35.889Z', ask_key: 'slack:C0ASMPYQLG3:1796836874.302319', action: dm('Destiny Arupi (U0AEW3TBYH1)', 'Jason Bays (U0A9V97949F)', 'IHWH (LOOP-1796421354990-IHWH) is closed') };
const dmPass = { check_id: 'IC-11', tool: 'send_nudge', at: '2026-12-09T17:26:11.361Z', ask_key: 'slack:C0ASMPYQLG3:1796837137.692389', action: dm('Ahad (U0AC6RFNP3P), Destiny Arupi (U0AEW3TBYH1)', '', 'a gentle nudge on 4FTI (LOOP-1796406110640-4FTI) and IHWH (LOOP-1796421354990-IHWH)') };
assert.deepEqual(recipientsOf(dmMiss.action), ['U0AEW3TBYH1'], 'a marked copy is not a recipient');
assert.equal(channelOf(dmMiss.ask_key), 'C0ASMPYQLG3');
assert.deepEqual(idsOf(dmPass.action).sort(), ['LOOP-1796406110640-4FTI', 'LOOP-1796421354990-IHWH']);
assert.equal(passFor(dmMiss, [dmPass]).check_id, 'IC-11', 'same person, same channel, shared record, inside 30 minutes: the DM that landed is the fix');
assert.equal(passFor(dmMiss, [{ ...dmPass, ask_key: 'slack:C0OTHER:1796837137.692389' }]), null, 'an ask in another channel is not the fix');
assert.equal(passFor(dmMiss, [{ ...dmPass, action: dm('Ahad (U0AC6RFNP3P)', '', 'IHWH (LOOP-1796421354990-IHWH)') }]), null, 'a DM to someone else is not the fix');
assert.equal(passFor(dmMiss, [{ ...dmPass, action: dm('Destiny Arupi (U0AEW3TBYH1)', '', 'WDOE (LOOP-1796753727220-WDOE)') }]), null, 'a DM about another record is not the fix');
assert.equal(passFor({ ...dmMiss, action: dm('Destiny Arupi (U0AEW3TBYH1)', '', 'a general check-in') }, [{ ...dmPass, action: dm('Destiny Arupi (U0AEW3TBYH1)', '', 'a general check-in') }]).check_id, 'IC-11', 'a DM naming no record matches on people and channel');
assert.equal(passFor(dmMiss, [{ ...dmPass, at: '2026-12-09T18:30:00.000Z' }]), null, 'outside 30 minutes it is left for a person');
assert.equal(passFor({ ...miss, ask_key: 'slack:C1:1' }, [{ ...same, ask_key: 'slack:C1:2' }]).check_id, 'IC-2', 'other tools keep the record rule; the query holds them to the same ask');
assert.equal(passFor({ ...dmMiss, tool: 'post_channel_message' }, [{ ...dmPass, tool: 'post_channel_message' }]), null, 'only send_nudge uses the people rule');
console.log('intent-heal: checks passed');
