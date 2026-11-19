// 序列帧（横向排成一条）的预览：按单帧的真实宽高比完整放进一个方框里。
// 站着的人很瘦、趴着的猫很宽，单帧比例要等图片加载完才知道；之前直接按方框宽度铺满，瘦的角色只露出下半截。
// 用法：外层方框 position: relative（或 flex 容器，底边对齐），里面放一个元素绑定 spriteFrameStyle(item)；
// 背景图横向是 N 帧，background-size 为 N×100% 100%，把 background-position-x 从 0% 动到 100% 就是逐帧播放。
import { reactive } from 'vue'

const ratios = reactive({}) // url → 单帧宽 / 高；0 表示还在加载

export function frameRatio(item) {
  if (!(item.url in ratios)) {
    ratios[item.url] = 0
    const image = new Image()
    image.onload = () => { ratios[item.url] = image.naturalWidth / Math.max(1, item.frames || 1) / image.naturalHeight || 1 }
    image.onerror = () => { ratios[item.url] = 1 }
    image.src = item.url
  }
  return ratios[item.url]
}

/** 单帧在方框里的宽高（百分比）和背景设置；加载完之前先隐藏，避免闪一下变形的图 */
export function spriteFrameStyle(item) {
  const ratio = frameRatio(item)
  return {
    backgroundImage: `url("${item.url}")`,
    backgroundSize: `${Math.max(1, item.frames || 1) * 100}% 100%`,
    backgroundRepeat: 'no-repeat',
    width: ratio >= 1 ? '100%' : `${ratio * 100}%`,
    height: ratio >= 1 ? `${100 / ratio}%` : '100%',
    visibility: ratio ? 'visible' : 'hidden',
  }
}
