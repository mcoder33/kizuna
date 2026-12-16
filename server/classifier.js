import { z } from 'zod';
import { normalizeRepeat, validRepeat, scheduleDisplay } from './repeat.js';
export const primaryTypes=['meeting_event','task','note','outcome_decision','idea_question'];
export const claimSchema=z.object({field:z.string(),value:z.unknown(),kind:z.enum(['fact','inference','assumption','unknown']),confidence:z.number().min(0).max(1),provenance:z.object({source:z.enum(['raw','rule','model']),evidence:z.string().max(300).optional()}),essential:z.boolean()});
export const classificationSchema=z.object({
  // Тип в разборе больше не спрашивается: любая запись — туду. Поле оставлено
  // для старых провайдеров и сохранённых ответов, значение по умолчанию — task.
  primaryType:z.enum(primaryTypes).optional().default('task'),
  entities:z.object({
    projects:z.array(z.string()).max(6),
    people:z.array(z.string()).max(8),
    when:z.union([z.string().max(120),z.object({date:z.string().max(10).nullable(),time:z.string().max(5).nullable(),end:z.string().max(5).nullable().optional()}).passthrough()]).nullable(),
    followUp:z.string().max(500).nullable(),
  }),
  additionalTypes:z.array(z.enum(primaryTypes)).max(3).optional().default([]),
  stepGoal:z.string().max(500).nullable().optional(),
  summary:z.string().min(1).max(500),
  // Описание туду: суть записи 1–3 предложениями. Ложится телом заметки.
  details:z.string().max(1000).optional().default(''),
  proposedActions:z.array(z.object({type:z.string().max(60),title:z.string().max(300),details:z.string().max(1000).optional().default(''),people:z.array(z.string()).max(8).optional().default([])})).max(5),
  // Оба поля добавлены к контракту модели; старые провайдеры их не присылают,
  // поэтому у них безопасные значения по умолчанию.
  completed:z.boolean().optional().default(false),
  ambiguity:z.object({field:z.string().max(40),question:z.string().max(300).nullable().optional()}).nullable().optional().default(null),
});
export const answerSchema=z.object({answer:z.string().min(1).max(3000),citationIds:z.array(z.string()).max(12)});

const isoDate=/^\d{4}-\d{2}-\d{2}$/;const isoTime=/^(\d{1,2}):(\d{2})$/;
function plainDate(date){return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`}
function today(now,timeZone){const parts=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);const get=type=>Number(parts.find(part=>part.type===type).value);return new Date(get('year'),get('month')-1,get('day'))}
function addDays(d,n){return new Date(d.getFullYear(),d.getMonth(),d.getDate()+n)}
export function currentDate(now=new Date(),timeZone='Europe/Samara'){return plainDate(today(now,timeZone))}

// Разбор смысла целиком на модели. Здесь остаётся только проверка формата:
// дата обязана быть ISO и лежать в правдоподобном окне, время — HH:MM.
// Это не классификация, а защита журнала от мусора в сохранённой проекции.
export function scheduleFromModel(when,now=new Date(),timeZone='Europe/Samara'){
  if(!when||typeof when!=='object'||Array.isArray(when))return null;
  const date=typeof when.date==='string'&&isoDate.test(when.date)?when.date:null;
  const timeMatch=typeof when.time==='string'?when.time.match(isoTime):null;
  const time=timeMatch&&Number(timeMatch[1])<=23&&Number(timeMatch[2])<=59?`${timeMatch[1].padStart(2,'0')}:${timeMatch[2]}`:null;
  if(!date&&!time)return null;
  if(date){const base=today(now,timeZone);if(date<plainDate(addDays(base,-366))||date>plainDate(addDays(base,731)))return null}
  // Конец — только при известном начале и строго после него: «с 11 до 12»
  // даёт блок в календаре, а конец без начала или раньше него — мусор.
  const endMatch=time&&typeof when.end==='string'?when.end.match(isoTime):null;
  const end=endMatch&&Number(endMatch[1])<=23&&Number(endMatch[2])<=59?`${endMatch[1].padStart(2,'0')}:${endMatch[2]}`:null;
  const endValid=end&&(Number(end.slice(0,2))*60+Number(end.slice(3)))>(Number(time.slice(0,2))*60+Number(time.slice(3)));
  // Повтор — только при дате и только целый: кривое правило или «до» раньше
  // первого экземпляра отбрасываются, срок остаётся разовым.
  const repeat=date?normalizeRepeat(when.repeat)||null:null;
  const repeatValid=repeat&&!(repeat.until&&repeat.until<date)?repeat:null;
  return {state:'ok',date,time,...(endValid?{end}:{}),...(repeatValid?{repeat:repeatValid}:{}),sortAt:date?`${date}T${time||'23:59'}:00`:null,display:scheduleDisplay({date,time,end:endValid?end:null,repeat:repeatValid})};
}

// День сделанного. «Доработал TCAM — поставь это на пятницу как результат»:
// у результата нет срока, зато есть день, когда это было. Раньше дата у
// сделанного отбрасывалась вместе со сроком, и запись, набранная в субботу
// ночью, ложилась в субботнее «Что делал». Будущее у сделанного — ошибка
// разбора («в пятницу» разрешили вперёд), такая дата отбрасывается.
export function doneOnFromModel(when,now=new Date(),timeZone='Europe/Samara'){
  const parsed=scheduleFromModel(when,now,timeZone);
  if(!parsed?.date||parsed.date>currentDate(now,timeZone))return null;
  return {date:parsed.date,time:parsed.time||null};
}
// Момент сделанного для occurred_at записи: названный день, время — названное
// или то, в которое запись набрали (дата сдвигается, часы остаются).
const wallParts=(at,timeZone)=>Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone,hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}).formatToParts(at).filter(part=>part.type!=='literal').map(part=>[part.type,Number(part.value)]));
export function doneOccurredAt(doneOn,baseIso,timeZone='Europe/Samara'){
  if(!doneOn?.date||!isoDate.test(doneOn.date))return null;
  const base=new Date(baseIso);
  if(Number.isNaN(base.getTime()))return null;
  const baseWall=wallParts(base,timeZone);
  const [hours,minutes]=doneOn.time&&isoTime.test(doneOn.time)?doneOn.time.split(':').map(Number):[baseWall.hour,baseWall.minute];
  const seconds=doneOn.time?0:baseWall.second;
  const [year,month,day]=doneOn.date.split('-').map(Number);
  const wanted=Date.UTC(year,month-1,day,hours,minutes,seconds);
  // Стенное время в поясе → мгновение: берём догадку в UTC и поправляем на
  // сдвиг, который пояс показывает для этой догадки.
  const guess=new Date(wanted);
  const seen=wallParts(guess,timeZone);
  const offset=Date.UTC(seen.year,seen.month-1,seen.day,seen.hour,seen.minute,seen.second)-wanted;
  return new Date(wanted-offset).toISOString();
}

// Заземление: сущность принимается, только если её начало встречается в записи.
// Модель нормализует падеж («Даниилом» → «Даниил»), но не имеет права
// добавлять людей и проекты, которых в тексте нет.
function groundedValues(candidates,raw,max){
  const lower=raw.toLowerCase(),out=[];
  for(const candidate of candidates||[]){
    if(typeof candidate!=='string')continue;
    const value=candidate.trim();
    if(!value||value.length>120)continue;
    const stem=value.toLowerCase().slice(0,Math.min(value.length,4));
    if(stem.length>=2&&lower.includes(stem)&&!out.some(existing=>existing.toLowerCase()===value.toLowerCase()))out.push(value);
  }
  return out.slice(0,max);
}

const ACTION_MIN_LENGTH=8;
function groundedActions(actions,raw,{summary='',followUp=null,minLength=ACTION_MIN_LENGTH}={}){
  const out=[];
  const taken=new Set([summary,followUp].filter(Boolean).map(value=>value.trim().toLowerCase()));
  for(const action of actions||[]){
    const title=typeof action?.title==='string'?action.title.trim().slice(0,300):'';
    if(title.length<minLength)continue;
    // Название дела модель пишет своими словами, как summary: дословности не
    // требуем. Люди — по-прежнему только названные в тексте.
    if(taken.has(title.toLowerCase()))continue;
    taken.add(title.toLowerCase());
    const details=typeof action?.details==='string'?action.details.trim().slice(0,1000):'';
    out.push({type:'task',title,details,people:groundedValues(action?.people,raw,8)});
    if(out.length===5)break;
  }
  return out;
}

// В старых ответах нет stepGoal. Явный null означает самостоятельные дела.
// У общей цели модель иногда оставляет первый шаг в summary, второй в followUp.
function splitPlan(parsed, raw, summary, followUp) {
  if (parsed.stepGoal === undefined) {
    return { summary, proposedActions: groundedActions(parsed.proposedActions, raw, { summary, followUp }) };
  }
  const goal = !parsed.completed && parsed.stepGoal?.trim();
  if (!goal) {
    return { summary, asSubtasks: false, proposedActions: groundedActions(parsed.proposedActions, raw, { summary }) };
  }
  // У явно названного шага бывает короткий заголовок («Оплатить», «Ответ»).
  let steps = groundedActions(parsed.proposedActions, raw, { minLength: 1 });
  if (steps.length < 2) {
    const first = steps[0]?.title.toLowerCase() === summary.toLowerCase();
    const pair = first ? [steps[0], { title: followUp }] : [{ title: summary }, steps[0] ?? { title: followUp }];
    steps = groundedActions(pair, raw, { minLength: 1 });
  }
  return steps.length >= 2
    ? { summary: goal, asSubtasks: true, proposedActions: steps }
    : { summary, asSubtasks: false, proposedActions: [] };
}

// Дату общего дела получают только его шаги. Время, повтор и уведомление
// остаются на родителе, иначе вместо одного напоминания придёт несколько.
export function actionClassification(title,parent,now=new Date(),timeZone='Europe/Samara',{details='',people=[],subtask=false}={}){
  const due = parent?.entities?.schedule;
  const schedule = subtask && due?.date && !due.defaulted
    ? { ...scheduleFromModel({ date: due.date }, now, timeZone), remind: 'off' }
    : null;
  const projects=(parent?.entities?.projects||[]).slice(0,6);
  const claims=[
    claim('type','task',true,0.9,'inference','split'),
    claim('projects',projects,projects.length===1,0.8,'fact','split'),
    claim('schedule',schedule,false,0.8,'inference','split'),
    claim('people',people,false,0.8,'fact','split'),
    claim('followUp',null,false,0,'unknown','split'),
  ];
  return toTodo({primaryType:'task',summary:title.slice(0,500),details:String(details||'').slice(0,1000),entities:{projects,people:people.slice(0,8),schedule,followUp:null},additionalTypes:[],proposedActions:[],completed:false,ambiguity:null,claims,confidence:Object.fromEntries(claims.map(item=>[item.field,item.confidence])),conflicts:{projects:false,schedule:false}},now,timeZone);
}

function claim(field,value,essential,confidence,kind,source){
  const filled=Array.isArray(value)?value.length>0:Boolean(value);
  return {field,value:value??null,kind:filled?kind:'unknown',confidence:filled?confidence:0,provenance:{source,evidence:filled?String(Array.isArray(value)?value.join(', '):typeof value==='object'?JSON.stringify(value):value).slice(0,300):undefined},essential};
}

// Запись без разбора: модель недоступна, а угадывать тип по тексту больше нечем.
// Проекции не создаются, запись честно помечается как требующая уточнения.
// Без модели «сделал X» по-прежнему видно: запись, которая начинается с глагола
// прошедшего времени совершенного вида, — отчёт о сделанном.
const PAST_DONE=/^\s*(?:сделал(?:а|и)?|отправил(?:а|и)?|написал(?:а|и)?|закрыл(?:а|и)?|сходил(?:а|и)?|созвонил(?:ся|ась|ись)|обсудил(?:а|и)?|пров(?:ёл|ел|ела|ели)|выложил(?:а|и)?|починил(?:а|и)?|оплатил(?:а|и)?|купил(?:а|и)?)(?![\p{L}])/iu;
export const startsWithDoneVerb=raw=>PAST_DONE.test(String(raw||''));
export function unclassifiedCapture(raw=''){
  const summary=String(raw).trim().slice(0,500)||'Запись без текста';
  const claims=[claim('type',null,true,0,'unknown','rule')];
  return {primaryType:'task',entities:{projects:[],people:[],schedule:null,followUp:null},additionalTypes:[],summary,details:'',proposedActions:[],completed:startsWithDoneVerb(raw),unclassified:true,ambiguity:{field:'type',question:'Запись сохранена без разбора: укажите тип.'},claims,confidence:Object.fromEntries(claims.map(c=>[c.field,c.confidence])),conflicts:{projects:false,schedule:false}};
}
export const classifyFallback=(raw='')=>unclassifiedCapture(raw);

// Одна сущность — туду. Что бы ни пришло из разбора, запись становится делом:
// тип task, дополнительных типов нет, вопрос «это дело или заметка?» не
// задаётся. Срок по умолчанию — сегодня: назван день («в пятницу») — остаётся
// он, названо только время — оно ложится на сегодня, не назван никакой —
// на сегодня целым днём. «Сделал X» (completed) срока не получает: у него
// есть день, когда это было (doneOn), а кружок закрывается при записи в журнал.
export function toTodo(classification,now=new Date(),timeZone='Europe/Samara'){
  if(!classification)return classification;
  const completed=classification.completed===true;
  const entities={...classification.entities};
  let defaulted=false;
  if(!completed){
    const current=entities.schedule;
    if(!current||!current.date){
      const schedule=scheduleFromModel({date:currentDate(now,timeZone),time:current?.time??null,end:current?.end??null},now,timeZone);
      if(schedule){entities.schedule={...schedule,defaulted:true,...(current?.remind!==undefined?{remind:current.remind}:{})};defaulted=true}
    }
  }
  const claims=(classification.claims||[]).map(item=>item.field==='type'?{...item,value:'task',kind:'inference',confidence:0.9}:item.field==='schedule'&&defaulted?{...item,value:entities.schedule,kind:'inference',confidence:0.9,provenance:{source:'rule',evidence:'по умолчанию — сегодня'}}:item);
  const ambiguity=classification.ambiguity?.field==='type'?null:(classification.ambiguity??null);
  const {unclassified,...rest}=classification;
  return {...rest,primaryType:'task',additionalTypes:[],details:classification.details||'',entities,completed,ambiguity,claims,confidence:Object.fromEntries(claims.map(item=>[item.field,item.confidence]))};
}

export function normalizeClassification(candidate,raw='',now=new Date(),source='model',timeZone='Europe/Samara'){
  const parsed=classificationSchema.parse(candidate);
  const completed=parsed.completed===true;
  const primaryType='task';
  const scheduleRelevant=!completed;
  const schedule=scheduleRelevant?scheduleFromModel(parsed.entities.when,now,timeZone):null;
  const doneOn=completed?doneOnFromModel(parsed.entities.when,now,timeZone):null;
  const people=groundedValues(parsed.entities.people,raw,8);
  const projects=groundedValues(parsed.entities.projects,raw,6);
  const nextAction=parsed.entities.followUp&&raw.toLowerCase().includes(parsed.entities.followUp.trim().toLowerCase().slice(0,Math.min(parsed.entities.followUp.trim().length,12)))?parsed.entities.followUp.trim().slice(0,500):null;
  const summary=(parsed.summary||'').trim().slice(0,500)||String(raw).trim().slice(0,500);
  const plan = splitPlan(parsed, raw, summary, nextAction);
  const followUp = plan.proposedActions.some(action => action.title.toLowerCase() === nextAction?.trim().toLowerCase()) ? null : nextAction;
  const additionalTypes=[];
  const ambiguity=parsed.ambiguity&&typeof parsed.ambiguity.field==='string'?{field:parsed.ambiguity.field,question:parsed.ambiguity.question||null}:null;
  const claims=[
    claim('type',primaryType,true,0.9,'inference',source),
    claim('projects',projects,projects.length===1,0.88,'fact',source),
    claim('schedule',schedule,false,0.88,'inference',source),
    claim('people',people,false,0.88,'fact',source),
    claim('followUp',followUp,false,0.88,'inference',source),
  ];
  const out={primaryType,...plan,details:(parsed.details||'').trim().slice(0,1000),entities:{projects,people,schedule,followUp,...(doneOn?{doneOn}:{})},additionalTypes,completed,ambiguity,claims,confidence:Object.fromEntries(claims.map(c=>[c.field,c.confidence])),conflicts:{projects:ambiguity?.field==='projects',schedule:ambiguity?.field==='schedule'}};
  return out;
}

// Гейт слушает только модель: она сама сообщает, что нельзя разобрать
// однозначно. Пороги уверенности были нужны правилам — модель либо разобрала
// запись, либо явно назвала поле, по которому нужен вопрос человеку.
export function gateClassification(c){
  if(c?.unclassified)return {level:'low',question:c.ambiguity?.question||'Запись сохранена без разбора: укажите тип.',field:'type',safeNote:true};
  const ambiguity=c?.ambiguity;
  if(ambiguity?.field){
    const conflicting=ambiguity.field==='schedule'||ambiguity.field==='projects';
    return {level:conflicting?'conflict':'low',question:ambiguity.question||null,field:ambiguity.field,...(ambiguity.field==='type'?{safeNote:true}:{})};
  }
  return {level:'high',question:null,field:null};
}

// Ручные параметры записи из карточки ввода. Запись всегда туду, поэтому
// primaryType из запроса игнорируется (старые клиенты и бот его ещё шлют);
// срок, важность и теги работают у любой записи.
export function parseCaptureOverrides(body,now=new Date(),timeZone='Europe/Samara'){
  const src=body||{};const out={};
  if(src.due!==undefined&&src.due!==null){
    if(typeof src.due!=='object'||Array.isArray(src.due))return{error:'invalid_due'};
    const date=src.due.date,time=src.due.time??null;
    if(typeof date!=='string'||(time!==null&&typeof time!=='string'))return{error:'invalid_due'};
    if(!scheduleFromModel({date,time},now,timeZone))return{error:'invalid_due'};
    const remind=src.due.remind;
    if(remind!==undefined&&remind!==null&&!(remind==='off'||(Number.isInteger(remind)&&remind>=0&&remind<=7*24*60)))return{error:'invalid_due'};
    // Повтор у срока: правило целиком, «до» не раньше первого экземпляра.
    const repeat=src.due.repeat===undefined||src.due.repeat===null?null:normalizeRepeat(src.due.repeat);
    if(repeat===undefined||(repeat?.until&&repeat.until<date))return{error:'invalid_due'};
    out.due={date,time,...(remind!==undefined&&remind!==null?{remind}:{}),...(repeat?{repeat}:{})};
  }
  if(src.priority!==undefined&&src.priority!==null){
    if(!['low','high','highest'].includes(src.priority))return{error:'invalid_priority'};
    out.priority=src.priority;
  }
  if(src.tags!==undefined&&src.tags!==null){
    if(!Array.isArray(src.tags)||src.tags.length>8)return{error:'invalid_tags'};
    const tags=[];
    for(const candidate of src.tags){
      if(typeof candidate!=='string')return{error:'invalid_tags'};
      const tag=candidate.trim().replace(/^#/,'').toLowerCase();
      if(!tag||tag.length>40)return{error:'invalid_tags'};
      if(!tags.includes(tag))tags.push(tag);
    }
    if(tags.length)out.tags=tags;
  }
  return{overrides:Object.keys(out).length?out:null};
}

// Наложение ручных параметров на классификацию (модельную или fallback).
// Заданное человеком — факт с уверенностью 1; ambiguity по этому полю снята.
export function applyUserOverrides(classification,overrides,now=new Date(),timeZone='Europe/Samara'){
  if(!overrides)return classification;
  const out={...classification,entities:{...classification.entities},claims:(classification.claims||[]).map(item=>({...item})),conflicts:{...(classification.conflicts||{})}};
  const setClaim=(field,value,essential)=>{
    const index=out.claims.findIndex(item=>item.field===field);
    const next={field,value,kind:'fact',confidence:1,provenance:{source:'raw',evidence:'user override'},essential:index>=0?out.claims[index].essential:Boolean(essential)};
    if(index>=0)out.claims[index]=next;else out.claims.push(next);
  };
  const clearAmbiguity=field=>{if(out.ambiguity?.field===field)out.ambiguity=null};
  // Внутренний путь (итог к делу): запись уже сделана. Срок становится днём,
  // когда это было, — как при «как результат» в тексте.
  if(overrides.completed===true&&out.completed!==true){
    const doneOn=out.entities.schedule?doneOnFromModel(out.entities.schedule,now,timeZone):null;
    out.completed=true;
    out.entities={...out.entities,schedule:null,...(doneOn?{doneOn}:{})};
    const scheduleIndex=out.claims.findIndex(item=>item.field==='schedule');
    if(scheduleIndex>=0)out.claims[scheduleIndex]={...out.claims[scheduleIndex],value:null,kind:'unknown',confidence:0};
  }
  const scheduleAllowed=!out.completed;
  if(overrides.due&&scheduleAllowed){
    const schedule=scheduleFromModel(overrides.due,now,timeZone);
    if(schedule){
      if(overrides.due.remind!==undefined&&overrides.due.remind!==null)schedule.remind=overrides.due.remind;
      out.entities.schedule=schedule;
      setClaim('schedule',schedule);
      out.conflicts.schedule=false;
      clearAmbiguity('schedule');
    }
  }
  if(overrides.priority)out.priority=overrides.priority;
  if(overrides.tags?.length)out.tags=overrides.tags;
  out.confidence=Object.fromEntries(out.claims.map(item=>[item.field,item.confidence]));
  return out;
}

// «Сделано», названное самим человеком: «Итог: …», «оформи как результат»,
// «Доработал TCAM — только поставь это на пятницу как результат». Типов у
// записи больше нет, но эта просьба значит «уже сделано»: модель её иногда
// пропускает, и запись должна закрыться сразу. Слова «заметка», «идея»,
// «задача», «встреча» ничего не меняют — всё равно туду. Правило узкое: только
// команда или слово с двоеточием в самом начале и «как <слово>» в хвосте.
const EXPLICIT_DONE_WORDS='итог\\p{L}*|результат\\p{L}*|отч[её]т\\p{L}*';
const EXPLICIT_VERBS='закинь|кинь|запиши|добавь|создай|сохрани|положи|занеси|оформи|заведи|сделай';
const EXPLICIT_HEAD=80;
const EXPLICIT_TAIL=60;
const EXPLICIT_TAIL_VERBS=`${EXPLICIT_VERBS}|поставь|отметь|запиши|занеси`;
const explicitDone={command:new RegExp(`^[^\\p{L}]*(?:${EXPLICIT_VERBS})\\s+(?:(?:в|как|это|мне|себе)\\s+)*(?:${EXPLICIT_DONE_WORDS})(?![\\p{L}])`,'iu'),label:new RegExp(`^[^\\p{L}]*(?:${EXPLICIT_DONE_WORDS})\\s*[:—–-]`,'iu'),ask:new RegExp(`(?:^|[^\\p{L}])(?:${EXPLICIT_TAIL_VERBS})\\s+(?:(?:это|мне|себе|его|её|их)\\s+)*(?:как|в)\\s+(?:${EXPLICIT_DONE_WORDS})(?![\\p{L}])`,'iu'),tail:new RegExp(`(?:^|[^\\p{L}])как\\s+(?:${EXPLICIT_DONE_WORDS})[^\\p{L}]*$`,'iu')};
export function explicitType(raw){
  const text=String(raw||'');
  const head=text.slice(0,EXPLICIT_HEAD),tail=text.trimEnd().slice(-EXPLICIT_TAIL);
  return explicitDone.command.test(head)||explicitDone.label.test(head)||explicitDone.ask.test(text)||explicitDone.tail.test(tail)?'outcome_decision':null;
}
// Просьба «как результат» закрывает запись: completed, срок превращается в
// день, когда это было (будущее отбрасывается), туду остаётся туду.
export function applyExplicitType(classification,raw,now=new Date(),timeZone='Europe/Samara'){
  if(!classification||classification.completed===true||!explicitType(raw))return classification;
  const doneOn=classification.entities?.schedule?doneOnFromModel(classification.entities.schedule,now,timeZone):null;
  const entities={...classification.entities,schedule:null,...(doneOn?{doneOn}:{})};
  const claims=(classification.claims||[]).map(item=>item.field==='schedule'?{...item,value:null,kind:'unknown',confidence:0}:item);
  return {...classification,completed:true,entities,claims,confidence:Object.fromEntries(claims.map(item=>[item.field,item.confidence]))};
}

export function shouldMaterializeProjections(c){return primaryTypes.includes(c.primaryType)&&!c.unclassified&&!c.conflicts?.schedule&&!c.conflicts?.projects}
export function makeProjections(captureId,c,undoGroupId){return [c.primaryType,...(c.additionalTypes||[])].map(projectionType=>({captureId,projectionType,payload:{title:c.summary,...c.entities},undoGroupId}))}
export function validateCitations(ids,allowed){return Array.isArray(ids)&&new Set(ids).size===ids.length&&(allowed.size===0?ids.length===0:ids.length>0)&&ids.every(id=>typeof id==='string'&&allowed.has(id))}

export const splitActionsOf = classification => (classification?.proposedActions || []).filter(action => action?.type === 'task' && typeof action.title === 'string');
// У новых записей есть явная связь шагов. Для прежних разборов сохраняем
// старое правило: одно дополнительное дело самостоятельно, несколько — пачка.
export const isContainer = classification => {
  if (classification?.completed === true) return false;
  const actions = splitActionsOf(classification).length;
  if (!actions || classification?.primaryType === 'meeting_event') return false;
  if (classification.primaryType === 'task') return classification.asSubtasks ?? (actions > 1);
  return true;
};
// Сложное дело — пачка под заголовком-делом: родитель остаётся делом, а дела
// из записи становятся его подзадачами. Пачка из заметки или отчёта — по-прежнему
// контейнер без туду с самостоятельными делами.
export const hasSplitSteps = classification => classification?.primaryType === 'task' && isContainer(classification);
