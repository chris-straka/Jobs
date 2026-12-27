/**
 * All movement on the page. CSS only, since the page runs no scripts.
 *
 * Every rule sits inside the no-preference query and only plays *towards* the
 * resting styles, so with reduced motion, or in a browser that lacks a feature,
 * the finished picture shows. Scroll-linked parts end once fully in view.
 */
export const HIKE_STEPS = 10;

/** Follows the --p0… offsets each marker carries, ending where it is drawn. */
const hike = Array.from(
  { length: HIKE_STEPS },
  (_, i) => `${(i / HIKE_STEPS) * 100}%{transform:translate(var(--p${i}))}`,
).join("");

export const MOTION_CSS = `
@media (prefers-reduced-motion:no-preference){
.trail{animation:beckon 1.8s linear infinite}
.done{stroke-dasharray:1;animation:walk 2.4s ease-out both}
.hiker{animation:hike var(--time) linear var(--wait) backwards,hop 2.6s ease-in-out calc(var(--time) + var(--wait)) infinite}
.hiker.interview,.hiker.offer{--hop:-6px}
.cloud path{animation:drift var(--time) linear var(--wait) infinite}
.birds g{animation:fly 44s linear -12s infinite}
.birds path{transform-box:fill-box;transform-origin:50% 100%;animation:flap .42s ease-in-out infinite alternate}
.birds path:nth-child(2){animation-duration:.5s}.birds path:nth-child(3){animation-duration:.46s}
.halo{transform-box:fill-box;transform-origin:center;animation:glow 7s ease-in-out infinite alternate}
.stars circle{animation:twinkle 3.4s ease-in-out infinite alternate}
.stars circle:nth-child(3n){animation-duration:2.3s}.stars circle:nth-child(3n+1){animation-duration:4.7s}
.pines path{transform-box:fill-box;transform-origin:50% 100%;animation:sway 4.2s ease-in-out infinite alternate}
.pines path:nth-child(2n){animation-duration:5.1s;animation-delay:-2s}.pines path:nth-child(3n){animation-duration:3.7s;animation-delay:-1s}
.flag{transform-box:fill-box;transform-origin:0 50%;animation:wave 1.1s ease-in-out infinite alternate}
.flame{transform-box:fill-box;transform-origin:50% 100%;animation:flicker .34s ease-in-out infinite alternate}
.flame.inner{animation-duration:.23s}
.fireglow{transform-box:fill-box;transform-origin:center;animation:glow 1.3s ease-in-out infinite alternate}
.smoke circle{transform-box:fill-box;transform-origin:center;animation:rise 4.8s ease-out infinite}
.smoke circle:nth-child(2){animation-delay:-1.6s}.smoke circle:nth-child(3){animation-delay:-3.2s}
.confetti rect{transform-box:fill-box;transform-origin:center;animation:burst 3.6s cubic-bezier(.15,.7,.4,1) var(--wait) 3 backwards}
.interview .on:not(.past) .dot,.offer .on:not(.past) .dot{animation:ping 2.2s ease-out infinite}
@keyframes beckon{from{stroke-dashoffset:0}to{stroke-dashoffset:-14}}
@keyframes walk{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}
@keyframes hike{${hike}}
@keyframes hop{0%,60%,to{translate:0 0}80%{translate:0 var(--hop,-3px)}}
@keyframes drift{from{transform:translateX(-90px)}to{transform:translateX(var(--end))}}
@keyframes fly{0%{transform:translate(-80px,150px)}15%{transform:translate(70px,120px)}30%{transform:translate(220px,150px)}45%{transform:translate(370px,95px)}60%{transform:translate(530px,60px)}75%,to{transform:translate(880px,30px)}}
@keyframes flap{to{transform:scaleY(.25)}}
@keyframes glow{from{transform:scale(.9);opacity:.35}to{transform:scale(1.15);opacity:.75}}
@keyframes twinkle{from{opacity:1}to{opacity:.25}}
@keyframes sway{from{transform:rotate(-1.4deg)}to{transform:rotate(1.8deg)}}
@keyframes wave{from{transform:skewY(-7deg)}to{transform:skewY(8deg) scaleX(.84)}}
@keyframes flicker{from{transform:scale(1,.86) skewX(-4deg)}to{transform:scale(.88,1.12) skewX(5deg)}}
@keyframes rise{0%{transform:none;opacity:0}20%{opacity:.5}to{transform:translate(20px,-62px) scale(2.4);opacity:0}}
@keyframes burst{0%{transform:none;opacity:0}8%{opacity:1}45%{transform:translate(var(--dx),var(--dy)) rotate(260deg);opacity:1}to{transform:translate(calc(var(--dx)*1.25),calc(var(--dy) + 170px)) rotate(700deg);opacity:0}}
@keyframes ping{from{box-shadow:0 0 0 0 var(--ping)}70%,to{box-shadow:0 0 0 11px transparent}}
@supports (animation-timeline:view()){
.sun{animation:sink linear both;animation-timeline:scroll(root);animation-range:0 640px}
.ridge3{--sink:34px;animation:sink linear both;animation-timeline:scroll(root);animation-range:0 640px}
.ridge2{--sink:17px;animation:sink linear both;animation-timeline:scroll(root);animation-range:0 640px}
.bars{view-timeline:--bars}
.bars i{transform-origin:50% 100%;animation:grow ease-out both;animation-timeline:--bars;animation-range:entry calc(var(--i)*5%) entry calc(50% + var(--i)*5%)}
.card{view-timeline:--card}
.steps li.past::before{transform-origin:0 50%;animation:reach ease-out both;animation-timeline:--card;animation-range:entry 35% entry 100%}
@keyframes sink{to{transform:translateY(var(--sink,130px))}}
@keyframes grow{from{transform:scaleY(0)}}
@keyframes reach{from{transform:scaleX(0)}}
}}
@media (prefers-color-scheme:dark) and (prefers-reduced-motion:no-preference){
.meteor{animation:streak 13s linear 3s infinite}
@keyframes streak{0%{transform:none;opacity:0}1%{opacity:1}6%,to{transform:translate(-230px,110px);opacity:0}}}
`;
