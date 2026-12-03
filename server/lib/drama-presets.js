// 漫剧老李 V8.2.0-SLIM 导演画风卡、前置锁与权威模板预设

export const DIRECTOR_CARDS = [
  {
    id: 'guoman-3d-real',
    name: '国漫3D半写实（校园/都市通用）',
    base: '3D CG动画',
    phrase: '3D国漫半写实·UE5物理光照·暖阳体积光·35~85mm浅景深',
    eraHint: '现代/当代写实器物与光影基准',
    artDirection: '3D国漫青春写实向，UE5次表面散射细腻肤质，自然布料物理褶皱，无2D粗黑描边',
    lighting: '自然侧光或窗格暖阳体积光，暗部补以清透天光，不灰不死黑',
    palette: '克制低饱和底色配鲜明主角服装识别色',
    cameraRules: '35~85mm浅景深，3D人物特写必带45度/侧视角度，禁正面平视特写',
    fixedRules: '全片保持同一头身比与PBR材质统一，人物服装与面部记忆点跨镜不漂移',
  },
  {
    id: '65',
    name: '65 · 国漫3D仙侠（玄机/凡人系）',
    base: '3D CG动画',
    phrase: '次世代国漫3D半写实·PBR丝绸金玉·丁达尔云雾·流光剑气',
    eraHint: '东方古风仙侠宗门与秘境奇观',
    artDirection: 'UE5次世代3D国漫半写实渲染，PBR物理材质光照，7.5~8头身修长东方仙侠骨相，无2D粗黑描边',
    lighting: '光比[1:4, 1:8]，冷冽高空天光或秘境灵光主照明，背光侧镀清冷法术轮廓光',
    palette: '主调玄青/月白/苍蓝仙家底色配幽蓝剑气/赤金符纹撞色',
    cameraRules: '18~85mm，大远景仙山纵深与85mm浅景深眼神特写交替',
    fixedRules: '织金云锦暗纹、冷锻寒铁剑器高光与丁达尔云雾分层清晰，禁2D粗黑描边',
  },
  {
    id: '71',
    name: '71 · 国漫3D进阶水墨（雾山/不良人系）',
    base: '3D CG动画',
    phrase: '国漫3D三渲二水墨·枯笔飞白描边·狂草墨韵刀气·朱砂留白对冲',
    eraHint: '东方武侠/玄幻水墨写意空间',
    artDirection: '国漫3D立体骨相与运镜结合三渲二国画水墨渲染，边缘带毛笔枯笔飞白轮廓线',
    lighting: '光比[1:4, 1:9]，写意留白与高反差剪影侧光',
    palette: '宣纸米白、焦墨黑配朱砂红与金粉点缀',
    cameraRules: '18~85mm，3D穿云环绕与极静留白远景交替',
    fixedRules: '保持完整3D立体体积感不退化为平面剪纸',
  },
  {
    id: '72',
    name: '72 · 东方神话3D奇幻（追光/新神榜系）',
    base: '3D CG动画',
    phrase: '东方神话3D电影感·织金玉石次表面散射·青绿赤金·巨物法相奇观',
    eraHint: '瑰丽东方神话/民国奇幻建筑',
    artDirection: '院线级东方神话3D动画电影渲染，丝绸美玉次表面散射细腻华美',
    lighting: '高动态范围全局光照，暖金与青绿冷暖对冲体积光',
    palette: '青绿山水底色配赤金霓虹撞色',
    cameraRules: '18~85mm，巨物法相仰拍与微表情浅景深特写',
    fixedRules: '发丝与披帛物理流体动态细腻，禁2D粗黑描边',
  },
  {
    id: '64',
    name: '64 · MAPPA高燃动画（2D厚涂）',
    base: '2D手绘动画',
    phrase: '次世代2D厚涂·重黑手绘描边·高对比冲击帧·广角透视',
    eraHint: '都市异能/热血少年漫世界',
    artDirection: '次世代2D厚涂动画结合3D摄影机运镜，重黑线手绘描边，明暗交界线带锋利排线质感',
    lighting: '光比[1:5, 1:9]，高对比硬阴影配黑白闪冲击帧',
    palette: '高对比暗底配高饱和高光冲击色',
    cameraRules: '18~50mm，广角透视变形配高速推拉跟拍',
    fixedRules: '手绘线条与排线阴影统一，禁廉价塑料3D',
  },
  {
    id: 'shinkai',
    name: '新海诚向 · 青春光斑（2D动画）',
    base: '2D手绘动画',
    phrase: '2D细腻光影动画·高饱和晴空云海·玻璃反射光斑·柔美逆光',
    eraHint: '现代都市青春校园/电车街道',
    artDirection: '精致2D赛璐璐结合超写实背景光影绘制，人物线条纤细柔和',
    lighting: '通透逆光晕染与强烈太阳光斑、玻璃水面反射高光',
    palette: '清澈钴蓝天空、晚霞粉紫配干净暖光高光',
    cameraRules: '35~85mm，天空留白构图与情绪切镜',
    fixedRules: '人物保持2D赛璐璐平涂质感与背景光影层次协调',
  },
  {
    id: '07',
    name: '07 · 路阳（冷峻武侠/悬疑实拍）',
    base: '真人实拍质感',
    phrase: '实拍胶片质感·冷青夜雨配暖橙火光·浅景深·1:8硬切快刃',
    eraHint: '真实物理写实材质与自然光源',
    artDirection: '真人电影级写实摄影，自然皮肤肌理与旧化织物磨损质感，零CG塑料感',
    lighting: '光比[1:6, 1:10]，冷青天光底色配暖橙烛火/灯笼单源强实用光',
    palette: '低饱和冷青灰底色与局部暖橙高光对冲',
    cameraRules: '24~85mm，贴身跟随手持微震配利落硬切',
    fixedRules: '自然毛孔纹理与实用光源方向跨镜连戏，禁动画磨皮网红脸',
  },
  {
    id: '03',
    name: '03 · 王家卫（霓虹抽帧情绪）',
    base: '真人实拍质感',
    phrase: '港片霓虹胶片·暗绿暖黄·前景遮挡偷窥感·浅景深抽帧',
    eraHint: '都市夜色/怀旧室内空间',
    artDirection: '真人胶片电影颗粒质感，微弱光晕与真实皮肤汗光',
    lighting: '光比[1:4, 1:6]，霓虹暗绿配钨丝暖黄实用光源',
    palette: '暗绿、琥珀黄与浓郁霓虹红',
    cameraRules: '35~85mm，门框/玻璃前景遮挡构图与轻微抽帧拖影',
    fixedRules: '保留真实环境杂物与前景虚化层次，禁均质平光',
  },
  {
    id: '39',
    name: '39 · 大卫·芬奇（精密冷绿悬疑）',
    base: '真人实拍质感',
    phrase: '冷黄绿青灰·低照度精密定焦·机械平推·1:8冷静高反差',
    eraHint: '现代都市刑侦/室内密闭空间',
    artDirection: '极度克制精准的现代写实电影摄影，冷峻写实肤质与硬朗表面质感',
    lighting: '光比[1:6, 1:8]，顶部冷绿荧光灯或窄窗冷灰实用光',
    palette: '冷黄绿、青灰与深炭黑低饱和色调',
    cameraRules: '27~50mm定焦，机械式平滑跟移与严谨水平构图',
    fixedRules: '低照度下仍保留暗部层次细节，禁糖果高饱和色',
  },
  {
    id: 'ink',
    name: '水墨写意二维（东方禅意古风）',
    base: '水墨二维',
    phrase: '传统宣纸水墨二维·焦墨实边与湿墨晕染·大留白意境·朱砂印点缀',
    eraHint: '古风山水/历史/志怪意境',
    artDirection: '手绘宣纸水墨二维动画，焦墨干笔轮廓配淡墨山水渲染与大面积留白',
    lighting: '东方散点柔光与墨色浓淡明暗对比',
    palette: '宣纸米白、浓淡墨灰配一点朱砂红或石青',
    cameraRules: '中远景留白构图配局部墨迹动态飞散',
    fixedRules: '轮廓线不完全洇散失形，保持宣纸纤维质感',
  },
]

export const DEFAULT_LOCKS = {
  videoModel: '2.5',
  segmentTransition: '换机位硬切',
  charLayout: '16:9四格纯图板',
  sceneScheme: '二合一方案C++',
  visualBase: '3D CG动画',
  directorCardId: 'guoman-3d-real',
  combatTier: 'auto',
}

export const COMBAT_TIER_VALUES = ['auto', 'none', 'R1', 'R2', 'R3']

export function normalizeLocks(raw) {
  let obj = raw
  if (typeof raw === 'string') {
    try { obj = JSON.parse(raw) } catch { obj = {} }
  }
  if (!obj || typeof obj !== 'object') obj = {}
  return {
    videoModel: obj.videoModel === '2.0' ? '2.0' : '2.5',
    segmentTransition: ['换机位硬切', '末帧定格', '空镜过渡', '技巧型转场'].includes(obj.segmentTransition)
      ? obj.segmentTransition : '换机位硬切',
    charLayout: obj.charLayout === '3:2八格拼版' ? '3:2八格拼版' : '16:9四格纯图板',
    sceneScheme: obj.sceneScheme === '双图方案C+' ? '双图方案C+' : '二合一方案C++',
    visualBase: ['3D CG动画', '2D手绘动画', '真人实拍质感', '水墨二维'].includes(obj.visualBase)
      ? obj.visualBase : '3D CG动画',
    directorCardId: typeof obj.directorCardId === 'string' && obj.directorCardId.trim()
      ? obj.directorCardId.trim() : 'guoman-3d-real',
    combatTier: COMBAT_TIER_VALUES.includes(obj.combatTier) ? obj.combatTier : 'auto',
  }
}

export function findDirectorCard(id) {
  return DIRECTOR_CARDS.find(c => c.id === id) || DIRECTOR_CARDS[0]
}
