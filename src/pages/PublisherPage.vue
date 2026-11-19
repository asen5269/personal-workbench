<script setup>
import { refreshServerJobs } from '../state/island-server-jobs.js'
import { computed, onMounted, onBeforeUnmount, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox, ElUpload, ElCheckboxGroup, ElPopover } from 'element-plus'
import { IconPlus, IconUpload, IconVideo, IconPhoto, IconFileText, IconSend, IconRefresh, IconArrowLeft, IconUsers, IconFolder } from '@tabler/icons-vue'
import '../css/publisher.css'

const props = defineProps({ section: { type: String, default: 'works' } })
const router = useRouter()
const state = reactive({ works: [], accounts: [], jobs: [], assets: [], platforms: [], engine: { ready: false, installation: {} } })
const loading = ref(true), error = ref(''), busy = ref(false), editor = ref(null), publishing = ref(null), selectedAccounts = ref([]), uploadProgress = ref(''), keyword = ref(''), showPlatforms = ref(false), publishedMode = ref('publish')
const newAccount = reactive({ name: '', platform: 'douyin' })
const statuses = { unchecked:'待检查', working:'操作中', ready:'已登录', expired:'登录失效', queued:'等待执行', running:'执行中', waiting_user:'等待操作', submitting:'提交中', submitted:'已投稿 · 待审核', draft:'已存草稿', published:'已发布', unknown:'需核对', failed:'未完成', cancelled:'已取消', complete:'已完成' }
const kinds = {video:'视频',note:'图文',article:'文章'}
const active = status => ['queued','running','waiting_user','submitting'].includes(status)
const platform = id => state.platforms.find(p => p.id === id)
const assetName = id => state.assets.find(a=>a.id===id)?.name || '文件已移除'
const filteredWorks = computed(()=>state.works.filter(w=>w.title.toLowerCase().includes(keyword.value.toLowerCase())))
const compatibleAccounts = computed(()=>state.accounts.filter(a=>platform(a.platform)?.kinds.includes(publishing.value?.kind)))
const activeJobs = computed(()=>state.jobs.filter(j=>active(j.status)).length)
// 账号登录/检查成功后的记录没有后续动作，默认折叠，让发布记录更突出；进行中和失败的仍然显示
const showMaintenance = ref(false)
const isQuietJob = j => j.action !== 'publish' && j.status === 'complete'
const visibleJobs = computed(()=>showMaintenance.value ? state.jobs : state.jobs.filter(j=>!isQuietJob(j)))
const hiddenJobs = computed(()=>showMaintenance.value ? 0 : state.jobs.length - visibleJobs.value.length)
const pageTitle = computed(()=>({works:'我的作品',jobs:'发布中心',accounts:'账号管理'})[props.section])
const pageDescription = computed(()=>({works:'保留一份原稿，为每个平台准备合适的表达。',jobs:'每个平台独立执行，随时查看进度与投稿结果。',accounts:'扫码登录自己的账号，登录状态保存在本机。'})[props.section])
let timer, disposed=false, polling=false
async function api(path='',method='GET',body){
  const r=await fetch('/api/publisher'+path,{method,...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})})
  const data=await r.json()
  if(!r.ok)throw Error(data.error||'请求失败')
  return data
}
async function load(){
  if(polling)return
  polling=true
  try{const data=await api();if(!disposed){Object.assign(state,data);error.value=''}}catch(e){if(!disposed)error.value=e.message}finally{polling=false;loading.value=false}
}
// 只在有任务或引擎安装进行中、且页面可见时才轮询；其余时间靠操作后刷新
const needsPolling=()=>!document.hidden&&(activeJobs.value>0||state.engine.installation?.status==='running'||state.accounts.some(a=>a.status==='working'))
onMounted(()=>{load();timer=setInterval(()=>{if(needsPolling())load()},2500)})
onBeforeUnmount(()=>{disposed=true;clearInterval(timer)})
async function perform(fn){if(busy.value)return;busy.value=true;try{await fn();await load(true)}catch(e){ElMessage.error(e.message)}finally{busy.value=false}}
function edit(w){editor.value=w?JSON.parse(JSON.stringify(w)):{kind:'video',title:'',description:'',tags:[],assets:[],cover:'',overrides:{},bilibiliCategory:'',bilibiliCopyright:'original',bilibiliSource:''};for(const p of state.platforms)editor.value.overrides[p.id]??={title:'',description:''};showPlatforms.value=false;tagText.value=editor.value.tags.join('，')}
const tagText=ref('')
function changeKind(){editor.value.assets=[];editor.value.cover=''}
function upload(file){return new Promise((resolve,reject)=>{const xhr=new XMLHttpRequest();xhr.open('POST','/api/publisher/assets?name='+encodeURIComponent(file.name));xhr.setRequestHeader('Content-Type','application/octet-stream');xhr.upload.onprogress=e=>{uploadProgress.value=file.name+' · '+(e.lengthComputable?Math.round(e.loaded/e.total*100)+'%':'导入中')};xhr.onload=()=>{let data;try{data=JSON.parse(xhr.responseText)}catch{return reject(Error('文件导入失败'))}xhr.status<300?resolve(data):reject(Error(data.error||'文件导入失败'))};xhr.onerror=()=>reject(Error('文件上传中断，请检查服务'));xhr.send(file)})}
async function importFiles(files,cover=false){if(!files.length)return;await perform(async()=>{for(const file of files){const item=await upload(file);state.assets.unshift(item);if(cover)editor.value.cover=item.id;else if(editor.value.kind==='video')editor.value.assets=[item.id];else editor.value.assets.push(item.id)}});uploadProgress.value=''}
async function save(){await perform(async()=>{const data={...editor.value,tags:tagText.value.split(/[,，\n]/).map(t=>t.trim().replace(/^#+/,'')).filter(Boolean)};await api('/works'+(data.id?'/'+data.id:''),data.id?'PUT':'POST',data);editor.value=null;ElMessage.success('作品已保存')})}
async function removeWork(w){try{await ElMessageBox.confirm('删除作品记录？本地素材与平台已发布内容会保留。','删除作品',{confirmButtonText:'删除',cancelButtonText:'取消'});await perform(()=>api('/works/'+w.id,'DELETE'))}catch{}}
function beginPublish(w){publishing.value=w;selectedAccounts.value=[];publishedMode.value='publish'}
async function publish(){await perform(async()=>{await api('/works/'+publishing.value.id+'/publish','POST',{accounts:selectedAccounts.value,mode:publishedMode.value});refreshServerJobs();publishing.value=null;ElMessage.success(publishedMode.value==='draft'?'已加入草稿同步队列':'已加入发布队列');router.push({name:'media-jobs'})})}
async function addAccount(){await perform(async()=>{if(!newAccount.name.trim())throw Error('请填写账号名称');await api('/accounts','POST',newAccount);newAccount.name=''})}
async function accountAction(a,action){await perform(async()=>{await api('/accounts/'+a.id+'/'+action,'POST',{});ElMessage.success(action==='login'?'已加入登录队列，请留意弹出的浏览器':'已加入检查队列')})}
async function removeAccount(a){try{await ElMessageBox.confirm('移除账号及本机登录状态？平台账号不会被删除。','移除账号',{confirmButtonText:'移除',cancelButtonText:'取消'});await perform(()=>api('/accounts/'+a.id,'DELETE'))}catch{}}
async function resolveJob(j,status){try{await ElMessageBox.confirm(status==='published'?'已在平台确认这条作品发布成功？':status==='draft'?'已在对应平台的草稿箱确认这份草稿保存成功？':j.mode==='draft'?'已在平台确认没有保存草稿？确认后可重新同步，请避免重复保存。':'已在平台确认没有发布？确认后可重新分发，请避免重复投稿。','核对发布结果',{confirmButtonText:'已核对',cancelButtonText:'返回'});await perform(()=>api('/jobs/'+j.id+'/resolve','POST',{status}))}catch{}}
async function install(){await perform(()=>api('/engine/install','POST',{}))}
const materialUpload=ref(null), coverUpload=ref(null)
let pendingImports=[], importScheduled=false
function queueImport(file,cover=false){
  pendingImports.push(file.raw)
  if(importScheduled)return
  importScheduled=true
  queueMicrotask(async()=>{
    const files=pendingImports;pendingImports=[];importScheduled=false
    await importFiles(files,cover)
    materialUpload.value?.clearFiles();coverUpload.value?.clearFiles()
  })
}
const size=n=>n>=1024**3?(n/1024**3).toFixed(1)+' GB':n>=1024**2?(n/1024**2).toFixed(1)+' MB':Math.ceil(n/1024)+' KB'
const time=n=>new Date(n).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})
</script>

<template>
<section class="publisher-page" :aria-label="pageTitle">
  <header class="publisher-heading"><div v-if="section!=='works'"><h1>{{pageTitle}}</h1><p>{{pageDescription}}</p></div><div class="publisher-actions"><span v-if="activeJobs" class="publisher-status" role="status">{{activeJobs}} 项任务进行中</span><el-button v-if="section==='works'&&!editor" type="primary" :icon="IconPlus" @click="edit()">新建作品</el-button><el-button v-else :icon="IconRefresh" :disabled="busy" @click="load()">刷新</el-button></div></header>
  <div v-if="error" class="publisher-notice is-error" role="alert">{{error}}<el-button text @click="load()">重试</el-button></div>
  <div v-if="loading" class="publisher-empty" role="status">正在读取自媒体工作区…</div>
  <template v-else>
  <div v-if="!state.engine.ready && section!=='accounts'" class="publisher-notice"><span>首次使用需要安装发布引擎；优先使用本机浏览器。</span><el-button text type="primary" @click="router.push({name:'media-accounts'})">前往账号管理</el-button></div>
  <template v-if="section==='works'">
    <Transition name="publisher-view" mode="out-in">
    <el-form v-if="editor" key="editor" class="publisher-editor" label-position="top" :disabled="busy" @submit.prevent="save">
      <div class="publisher-editor-heading"><el-button text :icon="IconArrowLeft" :disabled="busy" @click="editor=null">返回作品</el-button><h2>{{editor.id?'编辑作品':'新建作品'}}</h2><el-button type="primary" native-type="submit" :loading="busy">保存作品</el-button></div>
      <div class="publisher-editor-columns"><div class="publisher-editor-main">
        <el-form-item class="publisher-field"><template #label>作品类型</template><el-select v-model="editor.kind" :disabled="busy" @change="changeKind"><el-option value="video" label="视频" /><el-option value="note" label="图文" /><el-option value="article" label="公众号文章" /></el-select></el-form-item>
        <el-form-item class="publisher-field"><template #label>作品标题</template><el-input v-model="editor.title" maxlength="1000" required placeholder="为这份作品起个名字" :disabled="busy" /></el-form-item>
        <el-form-item class="publisher-field"><template #label>{{editor.kind==='article'?'文章正文':'正文 / 简介'}}</template><el-input type="textarea" v-model="editor.description" :rows="editor.kind==='article'?12:6" maxlength="20000" :required="editor.kind==='article'" :disabled="busy" :placeholder="editor.kind==='article'?'填写公众号文章正文，保留段落换行':'填写作品介绍，可为不同平台单独调整'" /></el-form-item>
        <el-form-item v-if="editor.kind!=='article'" class="publisher-field"><template #label>话题</template><el-input v-model="tagText" placeholder="用逗号分隔，最多 10 个" :disabled="busy" /></el-form-item>
        <el-button text class="publisher-disclosure" :aria-expanded="showPlatforms" aria-controls="publisher-platform-fields" @click="showPlatforms=!showPlatforms"><span>按平台调整标题与正文</span><span aria-hidden="true">{{showPlatforms?'−':'＋'}}</span></el-button>
        <Transition name="publisher-view"><div v-if="showPlatforms" id="publisher-platform-fields" class="publisher-platform-fields"><section v-for="p in state.platforms.filter(p=>p.kinds.includes(editor.kind))" :key="p.id"><h3>{{p.name}}</h3><template v-if="p.id==='bilibili'"><el-form-item class="publisher-field"><template #label>B站分区</template><el-input v-model="editor.bilibiliCategory" maxlength="100" placeholder="一级分区/二级分区，例如：科技/计算机技术" /></el-form-item><el-form-item class="publisher-field"><template #label>投稿类型</template><el-select v-model="editor.bilibiliCopyright"><el-option value="original" label="自制" /><el-option value="reprint" label="转载" /></el-select></el-form-item><el-form-item v-if="editor.bilibiliCopyright==='reprint'" class="publisher-field"><template #label>转载来源</template><el-input v-model="editor.bilibiliSource" maxlength="1000" placeholder="原作品链接或来源" /></el-form-item></template><el-form-item class="publisher-field"><template #label>平台标题 · 最多 {{p.titleLimit}} 字</template><el-input v-model="editor.overrides[p.id].title" :maxlength="p.titleLimit" placeholder="留空使用作品标题" /></el-form-item><el-form-item class="publisher-field"><template #label>{{editor.kind==='article'?'平台正文':'平台简介'}}</template><el-input type="textarea" v-model="editor.overrides[p.id].description" :rows="3" maxlength="20000" placeholder="留空使用作品正文" /></el-form-item></section></div></Transition>
      </div><aside class="publisher-materials"><h3>{{editor.kind==='video'?'视频素材':editor.kind==='article'?'文章配图':'图片素材'}}</h3><ElUpload ref="materialUpload" class="publisher-material-upload" drag :auto-upload="false" :show-file-list="false" :disabled="busy" :multiple="editor.kind!=='video'" :accept="editor.kind==='video'?'.mp4,.mov,.webm,.m4v':'.png,.jpg,.jpeg,.webp'" :on-change="file=>queueImport(file)"><div class="publisher-dropzone" :class="{'is-disabled':busy}"><IconUpload :size="24" aria-hidden="true"/><strong>{{busy&&uploadProgress?uploadProgress:'从本机导入'}}</strong><span>{{editor.kind==='video'?'MP4 / MOV / WebM / M4V，单个最大 2GB':'PNG / JPG / WebP，最多 18 张'}}</span></div></ElUpload>
        <ul class="publisher-file-list"><li v-for="(id,i) in editor.assets" :key="id"><span>{{assetName(id)}}</span><el-button text :disabled="busy" :aria-label="'移除素材 '+assetName(id)" @click="editor.assets.splice(i,1)">移除</el-button></li></ul>
        <el-form-item class="publisher-field"><template #label>使用已导入素材</template><el-select :model-value="''" placeholder="选择素材" :disabled="busy" @change="id=>{if(id&&!editor.assets.includes(id)){if(editor.kind==='video')editor.assets=[id];else editor.assets.push(id)}}"><el-option v-for="a in state.assets.filter(a=>a.type===(editor.kind==='video'?'video':'image'))" :key="a.id" :value="a.id" :label="a.name+' · '+size(a.size)" /></el-select></el-form-item>
        <h3>封面{{editor.kind==='article'?'（必填）':'（可选）'}}</h3><ElUpload ref="coverUpload" :auto-upload="false" :show-file-list="false" accept=".png,.jpg,.jpeg,.webp" :disabled="busy" :on-change="file=>queueImport(file,true)"><el-button :disabled="busy" :icon="IconUpload">{{editor.cover?assetName(editor.cover):'选择封面图片'}}</el-button></ElUpload><el-button v-if="editor.cover" text :disabled="busy" @click="editor.cover=''">移除封面</el-button>
        <p class="publisher-muted">素材保存在本机，保存作品后再选择分发账号。</p>
      </aside></div>
    </el-form>
    <div v-else key="listing">
      <div v-if="state.works.length" class="publisher-toolbar"><div class="publisher-search"><el-input aria-label="搜索作品" clearable v-model="keyword" placeholder="搜索作品标题" type="search" /></div><span class="publisher-muted">{{filteredWorks.length}} 份作品</span></div>
      <div v-if="!filteredWorks.length" class="publisher-empty"><IconFolder :size="42" stroke-width="1.3" aria-hidden="true"/><h2>{{state.works.length?'没有找到作品':'让作品，从这里出发'}}</h2><p>{{state.works.length?'试试其他关键词。':'导入视频、图文或文章，编辑一次，再分发到自己的账号。'}}</p><el-button v-if="!state.works.length" type="primary" :icon="IconPlus" @click="edit()">创建第一份作品</el-button></div>
      <div v-else class="publisher-work-list"><article v-for="w in filteredWorks" :key="w.id" class="publisher-work"><div class="publisher-work-icon"><component :is="w.kind==='video'?IconVideo:w.kind==='note'?IconPhoto:IconFileText" :size="26" stroke-width="1.5" aria-hidden="true"/></div><div class="publisher-work-copy"><span class="publisher-muted">{{kinds[w.kind]}} · {{time(w.updated)}}</span><h2>{{w.title}}</h2><p>{{w.description||w.assets.map(assetName).join('、')}}</p></div><div class="publisher-work-actions"><el-button text :disabled="busy" @click="edit(w)">编辑</el-button><el-button text type="danger" :disabled="busy" @click="removeWork(w)">删除</el-button><el-button type="primary" :icon="IconSend" :disabled="busy" @click="beginPublish(w)">分发作品</el-button></div></article></div>
    </div></Transition>
  </template>
  <template v-else-if="section==='accounts'">
    <section class="publisher-engine" aria-label="发布引擎">
      <div class="publisher-engine-summary"><strong>发布引擎</strong><el-tag size="small" :type="state.engine.installation.status==='failed'?'danger':state.engine.installation.status==='running'?'warning':state.engine.ready?'success':'info'" role="status">{{state.engine.installation.status==='running'?'安装中':state.engine.installation.status==='failed'?'安装失败':state.engine.ready?'已就绪':'未安装'}}</el-tag></div>
      <div class="publisher-engine-actions">
        <ElPopover placement="bottom-end" trigger="click" :width="320" popper-class="publisher-engine-popover" transition="publisher-engine-details"><template #reference><el-button text size="small">详情</el-button></template><div class="publisher-engine-details"><strong>发布引擎</strong><p>{{state.engine.ready?'使用独立浏览器会话，登录状态保存在本机。':'需要 Python 3.10–3.12，优先使用本机 Chrome，缺失时下载 Chromium。'}}</p><p v-if="state.engine.revision">social-auto-upload · {{state.engine.revision.slice(0,8)}}</p></div></ElPopover>
        <el-button size="small" :type="state.engine.ready?'':'primary'" :loading="state.engine.installation.status==='running'" :disabled="busy||!!activeJobs" @click="install">{{state.engine.ready?'检查安装':'安装引擎'}}</el-button>
      </div>
      <p v-if="['running','failed'].includes(state.engine.installation.status)&&state.engine.installation.message" class="publisher-engine-message" :class="{'publisher-error':state.engine.installation.status==='failed'}" :role="state.engine.installation.status==='failed'?'alert':'status'">{{state.engine.installation.message}}</p>
    </section>
    <el-form class="publisher-account-form" label-position="top" :disabled="busy" @submit.prevent="addAccount"><el-form-item class="publisher-field"><template #label>平台</template><el-select v-model="newAccount.platform"><el-option v-for="p in state.platforms" :value="p.id" :key="p.id" :label="p.name" /></el-select></el-form-item><el-form-item class="publisher-field"><template #label>账号名称</template><el-input v-model="newAccount.name" maxlength="60" required placeholder="例如：我的摄影号" /></el-form-item><el-button type="primary" native-type="submit" :loading="busy" :icon="IconPlus">添加账号</el-button></el-form>
    <div v-if="!state.accounts.length" class="publisher-empty"><IconUsers :size="38" aria-hidden="true"/><h2>连接你的创作账号</h2><p>添加账号后点击“扫码登录”，在专用浏览器完成验证。</p></div>
    <el-table v-else :data="state.accounts" row-key="id" class="publisher-account-table" aria-label="创作账号列表" size="small">
      <el-table-column prop="name" label="账号名称" min-width="220" show-overflow-tooltip><template #default="{row}"><strong class="publisher-account-title">{{row.name}}</strong></template></el-table-column>
      <el-table-column label="平台" width="110"><template #default="{row}">{{platform(row.platform)?.name||row.platform}}</template></el-table-column>
      <el-table-column label="登录状态" width="120"><template #default="{row}"><el-tag size="small" effect="light" :type="row.status==='ready'?'success':row.status==='expired'?'danger':row.status==='working'?'warning':'info'">{{statuses[row.status]||row.status}}</el-tag></template></el-table-column>
      <el-table-column label="操作" width="264" align="right"><template #default="{row}"><div class="publisher-account-operations"><el-button size="small" :disabled="busy||!state.engine.ready||row.status==='working'" @click="accountAction(row,'login')">扫码登录</el-button><el-button size="small" text :disabled="busy||!state.engine.ready||row.status==='working'" @click="accountAction(row,'check')">检查登录</el-button><el-button size="small" text type="danger" :disabled="busy||row.status==='working'" :aria-label="'移除账号 '+row.name" @click="removeAccount(row)">移除</el-button></div></template></el-table-column>
    </el-table>
    <p class="publisher-footnote">登录过期、验证码及微信确认需在浏览器完成。公众号可能需要管理员扫码确认；平台页面变化时任务会停止并提示处理。</p>
  </template>
  <template v-else>
    <div v-if="!state.jobs.length" class="publisher-empty"><IconSend :size="40" stroke-width="1.3" aria-hidden="true"/><h2>还没有发布任务</h2><p>从“我的作品”选择内容与账号，每个平台会分别记录进度。</p><el-button type="primary" @click="router.push({name:'media-works'})">前往我的作品</el-button></div>
    <div v-if="hiddenJobs" class="publisher-toolbar"><el-checkbox v-model="showMaintenance">显示已完成的账号维护记录（登录、检查）· {{hiddenJobs}} 条</el-checkbox></div>
    <el-checkbox v-else-if="showMaintenance" v-model="showMaintenance" class="publisher-muted">显示已完成的账号维护记录（登录、检查）</el-checkbox>
    <p v-if="state.jobs.length&&!visibleJobs.length" class="publisher-muted">暂无分发记录。已完成的账号登录与检查记录已折叠。</p>
    <ol v-else-if="state.jobs.length" class="publisher-job-list"><li v-for="j in visibleJobs" :key="j.id" class="publisher-job"><div class="publisher-job-top"><span class="publisher-status" :data-status="j.status">{{statuses[j.status]||j.status}}</span><time>{{time(j.created)}}</time></div><h2>{{j.title||({login:'账号登录',check:'检查登录状态'})[j.action]}}</h2><p class="publisher-muted">{{platform(j.platform)?.name}} · {{j.accountName}}</p><p class="publisher-job-message" role="status">{{j.message}}</p><div v-if="active(j.status)||['unknown','submitted'].includes(j.status)" class="publisher-actions"><el-button v-if="active(j.status)" text :disabled="busy" @click="perform(()=>api('/jobs/'+j.id+'/cancel','POST',{}))">{{j.status==='queued'?'取消任务':'停止执行'}}</el-button><template v-else><el-button text type="primary" :disabled="busy" @click="resolveJob(j,j.mode==='draft'?'draft':'published')">{{j.mode==='draft'?'已在平台确认草稿':'已在平台确认发布'}}</el-button><el-button text :disabled="busy" @click="resolveJob(j,'failed')">{{j.mode==='draft'?'确认未保存':'确认未发布'}}</el-button></template></div></li></ol>
    <p class="publisher-footnote">“已投稿”表示平台已接收提交，公开展示仍受平台审核影响。结果不明时请先核对原记录，避免重复发布。</p>
  </template>
  </template>
  <el-dialog class="publisher-dialog" :model-value="!!publishing" @update:model-value="value=>{if(!value&&!busy)publishing=null}" title="分发作品" width="min(620px, 94vw)" :close-on-click-modal="false" :before-close="done=>{if(!busy)done()}">
    <template v-if="publishing"><el-form class="publisher-distribution" label-position="top" :disabled="busy"><h3>{{publishing.title}}</h3><p class="publisher-muted">选择需要同步的账号，任务将逐个执行。</p><div v-if="!compatibleAccounts.length" class="publisher-notice">还没有支持此作品类型的账号。<el-button text type="primary" @click="publishing=null;router.push({name:'media-accounts'})">添加账号</el-button></div><ElCheckboxGroup v-model="selectedAccounts"><el-checkbox v-for="a in compatibleAccounts" :key="a.id" class="publisher-account-choice" :value="a.id" :disabled="busy||a.status!=='ready'||(publishedMode==='draft'&&!platform(a.platform)?.draftKinds?.includes(publishing.kind))"><span><strong>{{a.name}}</strong><small>{{platform(a.platform)?.name}} · {{publishedMode==='draft'&&!platform(a.platform)?.draftKinds?.includes(publishing.kind)?'暂不支持同步草稿':statuses[a.status]}}</small></span></el-checkbox></ElCheckboxGroup><el-form-item class="publisher-field"><template #label>操作</template><el-select v-model="publishedMode" @change="selectedAccounts=[]"><el-option value="publish" label="发布作品" /><el-option value="draft" label="同步草稿" /></el-select></el-form-item><p v-if="selectedAccounts.some(id=>['bilibili','wechat'].includes(state.accounts.find(a=>a.id===id)?.platform))" class="publisher-muted">公众号可能需要管理员扫码确认，B站需要预先填写分区。</p></el-form></template><template #footer><el-button :disabled="busy" @click="publishing=null">取消</el-button><el-button type="primary" :loading="busy" :disabled="!state.engine.ready||!selectedAccounts.length" @click="publish">{{publishedMode==='draft'?'同步草稿':'开始分发'}} {{selectedAccounts.length||''}}</el-button></template>
  </el-dialog>
</section>
</template>
