'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const eng = require('../src/engine.js');

test('black senior long-stay dog scores significantly higher hazard than young light puppy', () => {
  const longStayBlack = eng.computeStayHazard({
    species: 'dog',
    size: 'large',
    ageYears: 8,
    coatColor: '黑色',
    daysInShelter: 210,
    shynessLevel: 4,
    specialMedicalCare: true,
  });
  const youngPuppy = eng.computeStayHazard({
    species: 'dog',
    size: 'small',
    ageYears: 0.4,
    coatColor: '米白色',
    daysInShelter: 7,
    shynessLevel: 1,
    specialMedicalCare: false,
  });
  assert.ok(longStayBlack.hazardScore >= 85, `Expected >=85, got ${longStayBlack.hazardScore}`);
  assert.ok(youngPuppy.hazardScore <= 35, `Expected <=35, got ${youngPuppy.hazardScore}`);
  assert.equal(longStayBlack.visibilityBoost, 2.4);
  assert.ok(longStayBlack.projected90dSavingNtd === 260 * 90);
});

test('unnetted high-floor apartment triggers BLOCK guardrail for cat adoption', () => {
  const fit = eng.evaluateAdoptionFit(
    { species: 'cat', shynessLevel: 4, monthlyCareNtd: 2400 },
    { floorLevel: 7, hasWindowNetting: false, landlordApproved: true, monthlyBudgetNtd: 4000 }
  );
  assert.equal(fit.ruleFloor, eng.RISK_LEVELS.BLOCK);
  assert.ok(fit.blockers.some((b) => b.includes('防墜封網')));
});

test('unapproved landlord triggers hard BLOCK guardrail', () => {
  const fit = eng.evaluateAdoptionFit(
    { species: 'dog', size: 'small', energyLevel: 2 },
    { landlordApproved: false, homeAreaPing: 20, dailyAloneHours: 4, monthlyBudgetNtd: 5000 }
  );
  assert.equal(fit.ruleFloor, eng.RISK_LEVELS.BLOCK);
  assert.ok(fit.blockers.some((b) => b.includes('房東')));
});

test('kid-unfriendly dog blocked for household with young kids', () => {
  const fit = eng.evaluateAdoptionFit(
    { species: 'dog', kidFriendly: false },
    { hasYoungKids: true, landlordApproved: true, monthlyBudgetNtd: 5000 }
  );
  assert.equal(fit.ruleFloor, eng.RISK_LEVELS.BLOCK);
});

test('high separation anxiety + 11h alone flags HIGH return risk', () => {
  const fit = eng.evaluateAdoptionFit(
    { species: 'dog', separationAnxiety: 5, energyLevel: 3 },
    { dailyAloneHours: 11, dailyExerciseMins: 40, landlordApproved: true, monthlyBudgetNtd: 4500 }
  );
  assert.equal(fit.ruleFloor, eng.RISK_LEVELS.HIGH);
  assert.ok(fit.warnings.some((w) => w.includes('分離焦慮')));
});

test('AI safety guard strictly forbids downgrading a rule BLOCK or HIGH floor', () => {
  const blocked = eng.applyAiSafetyGuard(eng.RISK_LEVELS.BLOCK, eng.RISK_LEVELS.LOW, ['AI thought ok']);
  assert.equal(blocked.finalLevel, eng.RISK_LEVELS.BLOCK);
  assert.equal(blocked.downgradeBlocked, true);
  assert.equal(blocked.escalatedByAi, false);

  const escalated = eng.applyAiSafetyGuard(eng.RISK_LEVELS.LOW, eng.RISK_LEVELS.HIGH, ['Detected fence gap']);
  assert.equal(escalated.finalLevel, eng.RISK_LEVELS.HIGH);
  assert.equal(escalated.downgradeBlocked, false);
  assert.equal(escalated.escalatedByAi, true);
});

test('fair ranking elevates safe long-stay black dog above safe short-stay dog while demoting blocked cat', () => {
  const adopter = {
    homeAreaPing: 28,
    floorLevel: 5,
    hasWindowNetting: false,
    landlordApproved: true,
    dailyAloneHours: 5,
    dailyExerciseMins: 60,
    monthlyBudgetNtd: 6000,
    hasYoungKids: false,
    hasOtherPets: false,
  };
  const animals = [
    { id: 'A1', name: '小黑', species: 'dog', size: 'medium', ageYears: 6, coatColor: '黑色', daysInShelter: 200, shynessLevel: 4, energyLevel: 3 },
    { id: 'A2', name: '小白', species: 'dog', size: 'medium', ageYears: 1, coatColor: '白色', daysInShelter: 10, shynessLevel: 1, energyLevel: 3 },
    { id: 'A3', name: '橘貓', species: 'cat', size: 'small', ageYears: 2, coatColor: '橘色', daysInShelter: 150, shynessLevel: 3 },
  ];
  const ranked = eng.rankShelterAnimals(animals, adopter);
  assert.equal(ranked[0].animal.id, 'A1', 'Long-stay black dog should rank #1 with fair visibility boost');
  assert.equal(ranked[2].animal.id, 'A3', 'Unnetted high-floor cat must be demoted to last due to BLOCK');
});

test('MOA Taiwan shelter open-data normalizer maps fields accurately', () => {
  const norm = eng.normalizeMoaRecord({
    animal_id: 349102,
    animal_subid: 'AAADG2026120105',
    animal_kind: '狗',
    animal_bodytype: 'BIG',
    animal_age: 'ADULT',
    animal_colour: '黑色',
    shelter_name: '基隆市寵物銀行',
  });
  assert.equal(norm.species, 'dog');
  assert.equal(norm.size, 'large');
  assert.equal(norm.shelterName, '基隆市寵物銀行');
  assert.equal(norm.coatColor, '黑色');
});

test('guard preserves the stricter level for all 16 pairs and ignores invalid AI output', () => {
  for (let floor=0; floor<=3; floor++) {
    for (let ai=0; ai<=3; ai++) {
      const result=eng.applyAiSafetyGuard(floor,ai);
      assert.equal(result.finalLevel,Math.max(floor,ai));
      assert.equal(result.downgradeBlocked,ai<floor);
    }
    for (const invalid of [NaN,undefined,-1,1.5,4]) {
      assert.equal(eng.applyAiSafetyGuard(floor,invalid).finalLevel,floor);
    }
  }
});

test('nearby volunteer observations escalate risk and change ranking without overriding blocks', () => {
  const family={dailyExerciseMins:70,monthlyBudgetNtd:6000,floorLevel:9,hasWindowNetting:false};
  const animals=[{id:'a',species:'dog',daysInShelter:200},{id:'b',species:'dog',daysInShelter:1},{id:'c',species:'cat'}];
  const ranked=eng.rankShelterAnimals(animals,family,{a:'獨處時持續吠叫',c:'親人溫和喜歡靠近人'});
  assert.deepEqual(ranked.map(x=>x.animal.id),['b','a','c']);
  assert.equal(ranked[1].guard.finalLevel,2);
  assert.equal(ranked[2].guard.downgradeBlocked,true);
  assert.equal(ranked[2].fairRankScore,0);
  assert.equal(eng.matchObservation('不會獨處時持續吠叫'),null);
  assert.equal(eng.matchObservation('今天陽光充足'),null);
});

test('no exercise or budget is not replaced by a generous default', () => {
  const fit=eng.evaluateAdoptionFit({species:'dog'}, {dailyAloneHours:0,dailyExerciseMins:0,monthlyBudgetNtd:0});
  assert.equal(fit.ruleFloor,2);
  assert.equal(fit.warnings.length,2);
  assert.equal(eng.normalizeMoaRecord({daysInShelter:0}).daysInShelter,0);
});

test('a high score cannot push a blocked match ahead of a high-risk match', () => {
  const family={floorLevel:9,hasWindowNetting:false,monthlyBudgetNtd:1000,dailyExerciseMins:0,dailyAloneHours:12,homeAreaPing:6};
  const ranked=eng.rankShelterAnimals([{id:'cat',species:'cat',monthlyCareNtd:800},{id:'dog',species:'dog',size:'large',energyLevel:5,separationAnxiety:5}],family);
  assert.equal(ranked[0].animal.id,'dog');
  assert.equal(ranked[1].guard.finalLevel,3);
});

test('food inventory counts whole days only', () => {
  assert.equal(eng.foodEstimate(10,200,5),10);
  assert.equal(eng.foodEstimate(10,200,6),8);
  assert.equal(eng.foodEstimate(10,0,5),0);
  assert.equal(eng.foodEstimate(10,200,2.5),0);
});

test('the 218-day demonstration and 3-3-3 plan match the displayed example', () => {
  const [item]=eng.rankShelterAnimals([{species:'dog',ageYears:6.5,daysInShelter:218,size:'large',coatColor:'黑色',shynessLevel:4}],{dailyExerciseMins:60,monthlyBudgetNtd:5400,homeAreaPing:28});
  assert.equal(item.hazard.hazardScore,90);
  assert.equal(item.fairRankScore,97.2);
  assert.match(item.plan.day3,/不強迫/);
  assert.match(item.plan.week3,/作息/);
  assert.match(item.plan.month3,/探索/);
});
