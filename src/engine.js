/**
 * ShelterMatch TW — 浪浪收容滯留預警、雙向適配與退養攔截核心引擎
 * 2026 法國皇家 AI for Pets（主題三：流浪動物福利）
 *
 * 100% 決定性核心 + 不可降級安全護欄（AI 僅輔助語意轉譯與風險升級，絕不可覆蓋硬性安全紅燈）。
 * 欄位對齊農業部全國動物收容管理系統公開資料結構（animal_kind, animal_colour, animal_age, animal_bodytype, shelter_name）。
 */
'use strict';

const RISK_LEVELS = Object.freeze({
  LOW: 0,
  CAUTION: 1,
  HIGH: 2,
  BLOCK: 3,
});

const RISK_LABELS = Object.freeze({
  0: '適合媒合（低退養風險）',
  1: '需行前補強（中度磨合）',
  2: '高退養風險（建議轉介合適浪浪）',
  3: '安全紅燈攔截（修正環境前不可送養）',
});

/**
 * 1. 收容滯留風險與籠內壓力優先曝光分數（Cox Hazard 風格對數線性風險模型）
 * 目的：主動偵測台灣收容所最易長期滯留之「黑犬、大型成犬、熟齡、害羞／需照護」個體，避免被可愛幼齡動物淹沒。
 */
function computeStayHazard(animal) {
  const days = Math.max(0, Number(animal.daysInShelter) || 0);
  const species = animal.species === 'cat' ? 'cat' : 'dog';
  const ageYears = Math.max(0.1, Number(animal.ageYears) || 1);
  const size = animal.size || 'medium'; // small | medium | large
  const coat = String(animal.coatColor || '').trim();
  const shyness = Math.min(5, Math.max(1, Number(animal.shynessLevel) || 2)); // 1=親人 .. 5=極度怕生
  const specialCare = Boolean(animal.specialMedicalCare);

  let logHazard = 0.0;
  const drivers = [];

  // (a) 滯留天數非線性籠內壓力曲線
  if (days >= 180) {
    logHazard += 0.95;
    drivers.push(`已滯留 ${days} 天（長期籠內緊迫高風險）`);
  } else if (days >= 90) {
    logHazard += 0.58;
    drivers.push(`已滯留 ${days} 天（超過 90 天曝光衰退期）`);
  } else if (days >= 30) {
    logHazard += 0.25;
    drivers.push(`入所 ${days} 天（進入常態待領期）`);
  }

  // (b) 台灣收容所實務常見「黑犬／深色毛偏見」係數
  if (/黑|深棕|虎斑/.test(coat)) {
    logHazard += species === 'dog' ? 0.38 : 0.22;
    drivers.push(`${coat}毛色曝光劣勢（啟動演算法加權補位）`);
  }

  // (c) 年齡層滯留係數（成犬／熟齡明顯低於幼齡領養率）
  if (ageYears >= 7) {
    logHazard += 0.65;
    drivers.push(`熟齡 ${ageYears.toFixed(1)} 歲（高齡待領優先關注）`);
  } else if (ageYears >= 2) {
    logHazard += 0.30;
    drivers.push(`成${species === 'dog' ? '犬' : '貓'} ${ageYears.toFixed(1)} 歲`);
  }

  // (d) 體型（大型犬於台灣都會公寓送養門檻較高）
  if (species === 'dog' && size === 'large') {
    logHazard += 0.35;
    drivers.push('中大型體型（需精準媒合空間與活動量）');
  }

  // (e) 怕生／社會化需求與醫療照護
  if (shyness >= 4) {
    logHazard += 0.42;
    drivers.push('高度怕生／需漸進社會化');
  }
  if (specialCare) {
    logHazard += 0.45;
    drivers.push('具慢性／特殊照護需求');
  }

  // Logistic 映射至 0–100 分數（baseline logHazard=0 -> ~22 分，>=2.2 -> ~95 分）
  const raw = 100 / (1 + Math.exp(-(logHazard * 1.45 - 1.25)));
  const hazardScore = Math.round(Math.min(99, Math.max(5, raw)));

  let priorityTier = '一般曝光';
  let visibilityBoost = 1.0;
  if (hazardScore >= 75) {
    priorityTier = '急迫曝光（紅色優先）';
    visibilityBoost = 2.4;
  } else if (hazardScore >= 50) {
    priorityTier = '中度滯留（琥珀加權）';
    visibilityBoost = 1.6;
  }

  // 收容所日均照護成本估算（飼料、清潔、人力、基礎預防）
  const dailyCareNtd = species === 'dog' ? (size === 'large' ? 260 : 210) : 180;
  const projected90dSavingNtd = dailyCareNtd * 90;

  return {
    hazardScore,
    priorityTier,
    visibilityBoost,
    dailyCareNtd,
    projected90dSavingNtd,
    drivers,
  };
}

/**
 * 2. 雙向適配與不可降級「退養／逃逸風險」攔截引擎
 */
function evaluateAdoptionFit(animal, adopter) {
  const species = animal.species === 'cat' ? 'cat' : 'dog';
  const size = animal.size || 'medium';
  const energy = Math.min(5, Math.max(1, Number(animal.energyLevel) || 3));
  const sepAnxiety = Math.min(5, Math.max(1, Number(animal.separationAnxiety) || 2));
  const shyness = Math.min(5, Math.max(1, Number(animal.shynessLevel) || 2));
  const kidFriendly = animal.kidFriendly !== false;
  const petFriendly = animal.petFriendly !== false;
  const monthlyCareEst = Number(animal.monthlyCareNtd) || (species === 'dog' ? (size === 'large' ? 4200 : 3000) : 2400);

  const areaPing = Math.max(3, Number(adopter.homeAreaPing) || 15);
  const aloneHours = Math.min(24, Math.max(0, Number(adopter.dailyAloneHours ?? 6) || 0));
  const walkMins = Math.max(0, Number(adopter.dailyExerciseMins ?? 30) || 0);
  const monthlyBudget = Math.max(0, Number(adopter.monthlyBudgetNtd ?? 3000) || 0);
  const hasWindowNet = Boolean(adopter.hasWindowNetting);
  const floorLevel = Math.max(1, Number(adopter.floorLevel) || 1);
  const hasYoungKids = Boolean(adopter.hasYoungKids);
  const hasOtherPets = Boolean(adopter.hasOtherPets);
  const landlordApproved = adopter.landlordApproved !== false;

  let score = 100;
  let ruleFloor = RISK_LEVELS.LOW;
  const blockers = [];
  const warnings = [];
  const strengths = [];

  // 硬性安全紅燈 1：租屋未獲房東書面同意（台灣棄養／退養最常見元凶之一）
  if (!landlordApproved) {
    ruleFloor = Math.max(ruleFloor, RISK_LEVELS.BLOCK);
    score -= 45;
    blockers.push('租屋未獲房東同意飼養：請先取得書面同意。');
  }

  // 硬性安全紅燈 2：高樓層未封窗領養貓咪（致命墜樓與逃逸風險）
  if (species === 'cat' && floorLevel >= 2 && !hasWindowNet) {
    ruleFloor = Math.max(ruleFloor, RISK_LEVELS.BLOCK);
    score -= 40;
    blockers.push(`住處位於 ${floorLevel} 樓且未施作防護網：領養貓咪前須完成全室門窗防墜封網。`);
  }

  // 硬性衝突 3：不親孩童＋家有幼兒
  if (!kidFriendly && hasYoungKids) {
    ruleFloor = Math.max(ruleFloor, RISK_LEVELS.BLOCK);
    score -= 40;
    blockers.push('這隻動物不適合與幼童同住，請改看其他配對。');
  }

  // 硬性衝突 4：高分離焦慮＋長時間獨處
  if (sepAnxiety >= 4 && aloneHours >= 10) {
    ruleFloor = Math.max(ruleFloor, RISK_LEVELS.HIGH);
    score -= 28;
    warnings.push(`分離焦慮指數 ${sepAnxiety}/5 且每日獨處 ${aloneHours} 小時，請先安排白天陪伴。`);
  } else if (aloneHours <= 6) {
    strengths.push(`每日獨處 ${aloneHours} 小時`);
  }

  // 硬性衝突 5：不親原住寵物＋家有其他毛孩
  if (!petFriendly && hasOtherPets) {
    ruleFloor = Math.max(ruleFloor, RISK_LEVELS.HIGH);
    score -= 25;
    warnings.push('此浪浪傾向單寵家庭，與原住寵物同住需高強度隔離磨合。');
  }

  // 活動量與空間檢核
  if (species === 'dog') {
    const neededWalk = energy >= 4 ? 60 : energy >= 3 ? 40 : 25;
    if (walkMins < neededWalk * 0.6) {
      ruleFloor = Math.max(ruleFloor, RISK_LEVELS.CAUTION);
      score -= 18;
      warnings.push(`活動量缺口：建議每日至少 ${neededWalk} 分鐘散步／嗅聞（目前 ${walkMins} 分鐘）。`);
    } else if (walkMins < neededWalk) {
      ruleFloor = Math.max(ruleFloor, RISK_LEVELS.CAUTION);
      warnings.push(`每日活動建議 ${neededWalk} 分鐘，目前 ${walkMins} 分鐘。`);
    } else {
      strengths.push(`每日 ${walkMins} 分鐘活動符合需求`);
    }
    if (size === 'large' && areaPing < 12) {
      ruleFloor = Math.max(ruleFloor, RISK_LEVELS.CAUTION);
      score -= 15;
      warnings.push(`室內 ${areaPing} 坪對大型犬偏小，請安排戶外活動。`);
    }
  } else if (hasWindowNet) {
    strengths.push('已完成門窗防墜封網，符合安全養貓標準');
  }

  // 預算現實檢核
  if (monthlyBudget < monthlyCareEst * 0.85) {
    ruleFloor = Math.max(ruleFloor, RISK_LEVELS.HIGH);
    score -= 22;
    warnings.push(`月預算 NT$${monthlyBudget} 低於基礎照護估算 NT$${monthlyCareEst}。`);
  } else if (monthlyBudget < monthlyCareEst) {
    ruleFloor = Math.max(ruleFloor, RISK_LEVELS.CAUTION);
    warnings.push(`每月尚差 NT$${monthlyCareEst - monthlyBudget}，請確認照護預算。`);
  } else {
    strengths.push(`月預算 NT$${monthlyBudget} 足以支應常態營養與預防照護`);
  }

  // 怕生浪浪需要溫和空間
  if (shyness >= 4 && !hasYoungKids && !hasOtherPets) {
    strengths.push('安靜單純的家庭結構非常有利於怕生浪浪建立信任');
    score = Math.min(100, score + 6);
  }

  score = Math.max(0, Math.min(100, Math.round(score)));

  return {
    fitScore: score,
    ruleFloor,
    riskLabel: RISK_LABELS[ruleFloor],
    blockers,
    warnings,
    strengths,
    monthlyCareEst,
  };
}

/**
 * 3. 不可降級 AI 安全護欄（AI 僅可升級風險提醒，絕不可把規則紅燈降為安全）
 */
function applyAiSafetyGuard(ruleFloor, aiSuggestedLevel, aiNotes = []) {
  const safeRule = Math.min(RISK_LEVELS.BLOCK, Math.max(RISK_LEVELS.LOW, Number(ruleFloor) || 0));
  const safeAi = Number.isInteger(aiSuggestedLevel) && aiSuggestedLevel >= 0 && aiSuggestedLevel <= 3 ? aiSuggestedLevel : safeRule;
  const downgradeBlocked = safeAi < safeRule;
  const finalLevel = Math.max(safeRule, safeAi);
  return {
    finalLevel,
    finalLabel: RISK_LABELS[finalLevel],
    downgradeBlocked,
    escalatedByAi: safeAi > safeRule,
    aiNotes: Array.isArray(aiNotes) ? aiNotes : [],
  };
}

/**
 * 4. 3-3-3 領養減壓照護計畫與「助糧代養」零成本募資估算（連結收容資源與領養人）
 */
function buildDecompressionPlan(animal) {
  const name = animal.name || '這位毛孩';
  const shy = (Number(animal.shynessLevel) || 2) >= 4;
  return {
    day3: shy
      ? `第 1–3 天（安全避難期）：為 ${name} 保留獨立安靜角落與遮蔽窩，不強迫抱摸，採「放下食物即退後」建立正向連結。`
      : `第 1–3 天（環境熟悉期）：固定餵食與如廁動線，減少訪客刺激，觀察食慾與排泄狀態。`,
    week3: `第 1–3 週（作息建立期）：固定每日散步／互動時段，記錄對門鈴、外出與獨處的反應；必要時預約獸醫完成基礎健檢與驅蟲。`,
    month3: `第 1–3 個月（信任穩定期）：逐步擴大社交與環境探索，維持穩定的體態評分（BCS）與預防照護排程，依適應狀況調整進度。`,
  };
}

/**
 * 5. 批次排序：兼顧「適配契合度」與「長期滯留公平加權」
 * 避免高曝光幼犬獨佔版面，同時保證紅燈阻擋個體不會排入推薦前段。
 */
function rankShelterAnimals(animals, adopter, notes = {}) {
  return animals
    .map((animal) => {
      const hazard = computeStayHazard(animal);
      const fit = evaluateAdoptionFit(animal, adopter);
      const match = matchObservation(notes[animal.id]);
      const review = Object.hasOwn(notes,animal.id) && (!match || match.safety || match.level>=3);
      const guard = applyAiSafetyGuard(review?3:fit.ruleFloor, match?.level);
      guard.review=Boolean(review);
      // 先按安全等級分組，組內再依適配度與滯留分排序。
      const fairRankScore =
        guard.finalLevel >= RISK_LEVELS.BLOCK
          ? 0
          : Math.round((fit.fitScore * 0.72 + hazard.hazardScore * 0.28) * 10) / 10;
      return {
        animal,
        hazard,
        fit,
        match, guard, fairRankScore,
        plan: buildDecompressionPlan(animal),
      };
    })
    .sort((a, b) => a.guard.finalLevel - b.guard.finalLevel || b.fairRankScore - a.fairRankScore);
}

/**
 * 6. 台灣全國動物收容管理系統公開資料欄位轉換（無縫接軌政府開放資料 JSON）
 */
function normalizeMoaRecord(rec) {
  const kindRaw = String(rec.animal_kind || '');
  const species = /貓|cat/i.test(kindRaw) ? 'cat' : 'dog';
  const bodyRaw = String(rec.animal_bodytype || '').toUpperCase();
  const size = bodyRaw === 'BIG' ? 'large' : bodyRaw === 'SMALL' ? 'small' : 'medium';
  const ageRaw = String(rec.animal_age || '').toUpperCase();
  const ageYears = ageRaw === 'CHILD' ? 0.6 : 4.0;
  return {
    id: String(rec.animal_id || rec.animal_subid || 'MOA-001'),
    name: rec.animal_subid ? `浪浪 #${String(rec.animal_subid).slice(-4)}` : '收容浪浪',
    species,
    size,
    ageYears,
    coatColor: String(rec.animal_colour || '米克斯'),
    shelterName: String(rec.shelter_name || '公立動物之家'),
    daysInShelter: Math.max(0, Number(rec.daysInShelter ?? 45) || 0),
    shynessLevel: Number(rec.shynessLevel) || 3,
    energyLevel: Number(rec.energyLevel) || 3,
    separationAnxiety: Number(rec.separationAnxiety) || 2,
    specialMedicalCare: Boolean(rec.specialMedicalCare),
    kidFriendly: rec.kidFriendly !== false,
    petFriendly: rec.petFriendly !== false,
  };
}

// 本機 1-NN：中文相鄰雙字的餘弦相似度。示例由設計者標記，低相似度交人工。
const observations = [
  ['獨處時持續吠叫並抓門', 2, '獨處時的壓力反應，請確認陪伴安排。'],
  ['家人離開就一直叫不停', 2, '離家後持續鳴叫，請安排短時間觀察。'],
  ['看到陌生人就躲起來', 1, '需要安靜空間，請放慢接觸進度。'],
  ['聽到門鈴會躲到桌下', 1, '對聲響敏感，請準備可躲藏的角落。'],
  ['獨處時安靜休息', 0, '這筆紀錄未提示額外風險。'],
  ['親人溫和喜歡靠近人', 0, '這筆紀錄未提示額外風險。'],
  ['個性親人喜歡被摸', 0, '這筆紀錄未提示額外風險。'],
  ['個性穩定愛撒嬌', 0, '這筆紀錄未提示額外風險。'],
];
function matchObservation(note) {
  if(/咬人|咬傷|咬了|咬過|想咬|撲咬|低吼|齜牙|攻擊|抓傷|護食/.test(note||'')) {
    if(/未曾|沒有|不會|從不/.test(note)) return null;
    return {safety:true,level:3,prompt:'先停止接觸，交由收容人員確認發生情境。'};
  }
  function pairs(text) {
    const chars = String(text || '').slice(0, 120).replace(/[^一-鿿]/g, '');
    return new Set(Array.from(chars.slice(1), (c, i) => chars[i] + c));
  }
  const query = pairs(note);
  if (query.size < 3 || /沒有|不會|未曾|並非|從不|不再|沒有再|無此/.test(note)) return null;
  let best = null;
  for (const [sample, level, prompt] of observations) {
    const ref = pairs(sample);
    const overlap = [...ref].filter(pair => query.has(pair)).length;
    const similarity = overlap / Math.sqrt(query.size * ref.size);
    if (similarity >= 0.45 && similarity > (best?.similarity ?? 0)) {
      best = {sample, level, prompt, similarity};
    }
  }
  return best;
}

function foodEstimate(kg, dailyGrams, animals) {
  if (![kg, dailyGrams, animals].every(x => Number.isFinite(x) && x > 0) || !Number.isInteger(animals)) return 0;
  return Math.floor(kg * 1000 / (dailyGrams * animals));
}

const exportedApi = {
  matchObservation, foodEstimate,
  RISK_LEVELS,
  RISK_LABELS,
  computeStayHazard,
  evaluateAdoptionFit,
  applyAiSafetyGuard,
  buildDecompressionPlan,
  rankShelterAnimals,
  normalizeMoaRecord,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = exportedApi;
}
if (typeof window !== 'undefined') {
  window.ShelterMatch = exportedApi;
}
