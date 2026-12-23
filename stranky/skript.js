/* Podstránky služeb: předvybraná služba ve formuláři na úvodní stránce a měření jen se souhlasem */
document.querySelectorAll("a[data-sluzba]").forEach(function(a){
  a.addEventListener("click",function(){try{if(a.dataset.sluzba)sessionStorage.setItem("mm_sluzba",a.dataset.sluzba)}catch(e){}});
});
(function(){
  var c=null;
  try{c=JSON.parse(localStorage.getItem("mm_consent"))}catch(e){}
  if(!c||c.a!==true||Date.now()-c.t>=31536000000)return;
  window.dataLayer=window.dataLayer||[];
  function gtag(){dataLayer.push(arguments)}
  gtag("consent","default",{ad_storage:"denied",ad_user_data:"denied",ad_personalization:"denied",analytics_storage:"granted"});
  var s=document.createElement("script");s.async=true;s.src="https://www.googletagmanager.com/gtag/js?id=G-FY1Y9R7VYQ";document.head.appendChild(s);
  gtag("js",new Date());gtag("config","G-FY1Y9R7VYQ");
})();
