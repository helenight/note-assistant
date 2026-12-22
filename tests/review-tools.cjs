module.exports=async page=>{
  const group=page.locator('.review-tools');
  if(await group.count()&&await group.getAttribute('open')===null)await group.locator('summary').click();
};
