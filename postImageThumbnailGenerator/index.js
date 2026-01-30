const {
  S3Client,
  GetObjectCommand,
  PutObjectCommand,
  ListObjectsV2Command
} = require("@aws-sdk/client-s3");
const sharp = require("sharp");
const axios = require("axios");

const s3 = new S3Client({ region: process.env.AWS_REGION });

const POST_IMAGE_PREFIX = "explore/images/posts/";
const POST_THUMB_PREFIX = "explore/thumbnails/posts/";

exports.handler = async (event) => {
  try {
    for (const record of event.Records) {
      const bucket = record.s3.bucket.name;
      const key = decodeURIComponent(
        record.s3.object.key.replace(/\+/g, " ")
      );

      // Only process post images
      if (!key.startsWith(POST_IMAGE_PREFIX)) continue;
      if (key.includes("/thumbnails/")) continue;

      const fileName = key.split("/").pop();
      const thumbKey = `${POST_THUMB_PREFIX}${fileName}`;

      // 🔍 Check if thumbnail already exists
      const listResponse = await s3.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: thumbKey
        })
      );

      if (listResponse.Contents?.length) {
        console.log(`Post thumbnail already exists: ${fileName}`);
        continue;
      }

      // 📥 Download original image
      const originalImage = await s3.send(
        new GetObjectCommand({ Bucket: bucket, Key: key })
      );

      const buffer = await streamToBuffer(originalImage.Body);

      // 🖼️ Generate post thumbnail (bigger than profile)
      const thumbnailBuffer = await sharp(buffer)
        .resize(400, 400, { fit: "cover" })
        .jpeg({ quality: 70 })
        .toBuffer();

      // 📤 Upload thumbnail
      await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: thumbKey,
          Body: thumbnailBuffer,
          ContentType: "image/jpeg"
        })
      );

      // 🔔 Notify backend
      const postImage = `${process.env.CLOUDFRONT_URL}/images/posts/${fileName}`;
      const thumbnailUrl = `${process.env.CLOUDFRONT_URL}/${thumbKey.replace(/^explore\//, "")}`;


      for (const url of [
        process.env.BACKEND_LIVE_API_URL,
        process.env.BACKEND_STAGING_API_URL
      ]) {
        await axios.post(
          url,
          {
            main_image: postImage,
            thumbnail_url: thumbnailUrl
          },
          {
            headers: { "X-Lambda-Key": process.env.LAMBDA_API_KEY }
          }
        );
      }

      console.log(`Post thumbnail created: ${fileName}`);
    }

    return { statusCode: 200 };
  } catch (error) {
    console.error("Post thumbnail error:", error);
    return { statusCode: 500, body: "Thumbnail generation failed" };
  }
};

const streamToBuffer = (stream) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    stream.on("data", (chunk) => chunks.push(chunk));
    stream.on("end", () => resolve(Buffer.concat(chunks)));
    stream.on("error", reject);
  });
